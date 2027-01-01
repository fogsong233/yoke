use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use webrtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest;
use webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication;
use webrtc::rtcp::payload_feedbacks::receiver_estimated_maximum_bitrate::ReceiverEstimatedMaximumBitrate;
use webrtc::rtcp::receiver_report::ReceiverReport;
use webrtc::rtp_transceiver::rtp_sender::RTCRtpSender;

pub(crate) struct Rate {
    max: u32,
    estimate: u32,
    target: u32,
    average_bits: usize,
    lowest_rtt: Option<u32>,
    refresh: bool,
}

impl Rate {
    pub fn new(max: u32) -> Self {
        Self {
            max,
            estimate: max,
            target: max,
            average_bits: 0,
            lowest_rtt: None,
            refresh: false,
        }
    }

    fn report(&mut self, lost: u8, rtt: Option<u32>) {
        if let Some(rtt) = rtt {
            self.lowest_rtt = Some(self.lowest_rtt.map_or(rtt, |lowest| lowest.min(rtt)));
        }
        let queued = self.lowest_rtt.zip(rtt).is_some_and(|(lowest, current)| {
            current - lowest > lowest / 2 + 3_932 // ~60 ms jitter tolerance in RTCP units
        });
        // RTCP fraction_lost is an unsigned fraction in units of 1/256.
        if lost >= 13 || queued {
            self.target = (self.target * 3 / 4).max(160);
        } else if lost <= 2 {
            self.target = (self.target + self.max / 20).min(self.max);
        }
    }

    pub fn cadence(&mut self, refresh: Duration, bytes: usize, work: Duration) -> Duration {
        // Capture is paced before encoding so a rate change preserves the current
        // prediction chain. Smooth individual keyframes over the sample window.
        self.average_bits = (self.average_bits * 7 + bytes * 8) / 8;
        let budget = self.target.min(self.estimate) as f64 * 1000.;
        // Cap cadence backoff to 120 ms (~8+ fps) so transient spikes never freeze the stream at 1 fps.
        work.max(refresh).max(Duration::from_secs_f64(
            (self.average_bits as f64 / budget).min(0.12),
        ))
    }

    pub fn refresh_requested(&mut self, encoder_age: Duration) -> bool {
        if encoder_age < Duration::from_millis(500) {
            return false;
        }
        std::mem::take(&mut self.refresh)
    }

    pub fn keyframe(&mut self) {
        self.refresh = false;
    }
}

fn short_ntp() -> u32 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let seconds = (now.as_secs() + 2_208_988_800) as u32;
    (seconds << 16) | ((u64::from(now.subsec_nanos()) << 16) / 1_000_000_000) as u32
}

pub(crate) async fn feedback(sender: &RTCRtpSender, rate: &Mutex<Rate>) {
    while let Ok((packets, _)) = sender.read_rtcp().await {
        let mut rate = rate.lock().unwrap();
        for packet in packets {
            let packet = packet.as_any();
            if let Some(report) = packet.downcast_ref::<ReceiverReport>() {
                let now = short_ntp();
                for sample in &report.reports {
                    let rtt = now
                        .wrapping_sub(sample.last_sender_report)
                        .wrapping_sub(sample.delay);
                    let rtt = (sample.last_sender_report != 0 && rtt < 10 << 16).then_some(rtt);
                    rate.report(sample.fraction_lost, rtt);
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
    fn loss_rtt_bandwidth_and_work_pace_the_same_encoder() {
        let mut rate = Rate::new(2000);
        let refresh = Duration::from_millis(17);
        let work = Duration::from_millis(12);
        for _ in 0..40 {
            rate.cadence(refresh, 5000, work);
        }
        let healthy = rate.cadence(refresh, 5000, work);
        rate.report(20, Some(5000));
        assert_eq!(rate.target, 1500);
        assert!(rate.cadence(refresh, 5000, work) > healthy);
        rate.report(0, Some(12_000));
        assert_eq!(rate.target, 1125);
        for _ in 0..10 {
            rate.report(0, Some(5100));
        }
        assert_eq!(rate.target, 2000);
        rate.estimate = 500;
        assert!(rate.cadence(refresh, 5000, work) >= healthy * 3);
        assert_eq!(
            rate.cadence(refresh, 5000, Duration::from_millis(110)),
            Duration::from_millis(110)
        );
    }
}
