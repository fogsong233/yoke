use std::sync::Mutex;
use std::time::Duration;
use webrtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest;
use webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication;
use webrtc::rtcp::payload_feedbacks::receiver_estimated_maximum_bitrate::ReceiverEstimatedMaximumBitrate;
use webrtc::rtcp::receiver_report::ReceiverReport;
use webrtc::rtp_transceiver::rtp_sender::RTCRtpSender;

pub(crate) struct Rate {
    max: u32,
    estimate: u32,
    target: u32,
    refresh: bool,
}

impl Rate {
    pub fn new(max: u32) -> Self {
        Self {
            max,
            estimate: max,
            target: max,
            refresh: false,
        }
    }

    pub fn limit(&mut self, max: u32) {
        self.max = self.max.min(max);
        self.estimate = self.estimate.min(self.max);
        self.target = self.target.min(self.max);
    }

    fn loss(&mut self, lost: u8) {
        // RTCP fraction_lost is an unsigned fraction in units of 1/256.
        self.target = match lost {
            13.. => (self.target * 3 / 4).max(160),
            0..=2 => (self.target + self.max / 20).min(self.max),
            _ => self.target,
        };
    }

    pub fn next(&mut self, current: u32, elapsed: Duration) -> Option<u32> {
        let next = self.target.min(self.estimate);
        let reduce = next * 5 <= current * 4 && elapsed >= Duration::from_secs(1);
        let increase = next * 4 >= current * 5 && elapsed >= Duration::from_secs(5);
        if reduce || increase || (self.refresh && elapsed >= Duration::from_millis(500)) {
            self.refresh = false;
            return Some(next);
        }
        None
    }
}

pub(crate) async fn feedback(sender: &RTCRtpSender, rate: &Mutex<Rate>) {
    while let Ok((packets, _)) = sender.read_rtcp().await {
        let mut rate = rate.lock().unwrap();
        for packet in packets {
            let packet = packet.as_any();
            if let Some(report) = packet.downcast_ref::<ReceiverReport>() {
                if let Some(loss) = report.reports.iter().map(|r| r.fraction_lost).max() {
                    rate.loss(loss);
                }
            } else if let Some(remb) = packet.downcast_ref::<ReceiverEstimatedMaximumBitrate>() {
                rate.estimate = ((remb.bitrate / 1000.) as u32).clamp(160, rate.max);
            } else if packet.is::<PictureLossIndication>() || packet.is::<FullIntraRequest>() {
                rate.refresh = true;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loss_decreases_bitrate_and_stable_feedback_restores_it_slowly() {
        let mut rate = Rate::new(2000);
        rate.loss(20);
        assert_eq!(rate.next(2000, Duration::from_millis(10)), None);
        assert_eq!(rate.next(2000, Duration::from_secs(1)), Some(1500));
        for _ in 0..10 {
            rate.loss(0);
        }
        assert_eq!(rate.next(1500, Duration::from_secs(2)), None);
        assert_eq!(rate.next(1500, Duration::from_secs(5)), Some(2000));
        rate.estimate = 500;
        assert_eq!(rate.next(2000, Duration::from_secs(1)), Some(500));
        rate.limit(400);
        for _ in 0..40 {
            rate.loss(0);
        }
        assert_eq!(rate.next(400, Duration::from_secs(60)), None);
        assert_eq!((rate.target, rate.max, rate.estimate), (400, 400, 400));
    }
}
