import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { headless } from "../../frontend/webview/tests/headless-drivers.mjs";
import { ProcessDesktop } from "../../node/src/desktop/native.ts";

const root = resolve(import.meta.dirname, "../..");
const target = resolve(process.env.CARGO_TARGET_DIR ?? join(root, "node/desktop-native/target"));
const primary = process.platform === "win32" && process.env.YOKE_TEST_DESKTOP_PRIMARY === "1";
const helper = join(
  target,
  "debug",
  "examples",
  process.platform === "win32" ? "offscreen.exe" : "offscreen",
);

test(
  "Edge decodes a native desktop stream and the helper exits after unwatch",
  { timeout: 65_000 },
  async (t) => {
    assert.ok(existsSync(helper), `Build the desktop offscreen example at ${helper}`);
    const browser = await headless("Edge", t);
    const child = spawn(helper, primary ? ["--primary-monitor"] : [], { windowsHide: true });
    let nativeLog = "";
    child.stderr.on("data", (chunk) => {
      nativeLog = (nativeLog + chunk).slice(-2500);
    });
    const exited = once(child, "exit");
    const desktop = new ProcessDesktop(child, () => {});
    t.after(() => desktop.close());

    const offer = await browser.value(`(async () => {
    const peer = new RTCPeerConnection();
    window.desktopPeer = peer;
    const video = document.createElement("video");
    video.muted = true;
    video.autoplay = true;
    window.desktopVideo = video;
    document.body.append(video);
    window.firstFrame = new Promise((resolve, reject) => {
      peer.ontrack = ({ track }) => {
        video.addEventListener("loadeddata", () => resolve([video.videoWidth, video.videoHeight]), { once: true });
        video.srcObject = new MediaStream([track]);
        video.play().catch(reject);
      };
    });
    peer.addTransceiver("video", { direction: "recvonly" });
    await peer.setLocalDescription(await peer.createOffer());
    if (peer.iceGatheringState !== "complete") {
      await new Promise((resolve) => {
        peer.addEventListener("icegatheringstatechange", () => {
          if (peer.iceGatheringState === "complete") resolve();
        });
      });
    }
    return peer.localDescription.sdp;
  })()`);
    const reply = await desktop.exchange({
      op: "video",
      viewer: 1,
      offer: {
        sdp: offer,
        route: "direct",
        servers: [],
        width: primary ? 3840 : 640,
        height: primary ? 2160 : 360,
        fps: primary ? 60 : 30,
      },
    });
    assert.equal(reply.data.length, 0);
    assert.match(reply.header.sdp, /^a=sendonly\r?$/m);
    await browser.value(
      `window.desktopPeer.setRemoteDescription(${JSON.stringify({ type: "answer", sdp: reply.header.sdp })})`,
    );
    const decoded = await browser.value(`(async () => {
    const frame = await Promise.race([window.firstFrame, new Promise((resolve) => setTimeout(resolve, 10000))]);
    if (frame) return frame;
    const peer = window.desktopPeer;
    const stats = [...(await peer.getStats()).values()].filter((item) => item.type === "inbound-rtp");
    return { state: peer.connectionState, ice: peer.iceConnectionState, paused: window.desktopVideo.paused, stats };
  })()`);
    if (primary) {
      assert.ok(Array.isArray(decoded), JSON.stringify({ decoded, nativeLog }));
      const timing = await browser.value(`new Promise((resolve) => {
        const video = window.desktopVideo;
        const samples = [];
        let frames = 0;
        const start = performance.now();
        const timer = setTimeout(async () => {
          const inbound = [...(await window.desktopPeer.getStats()).values()]
            .find((stat) => stat.type === "inbound-rtp" && stat.kind === "video");
          resolve({ width: video.videoWidth, height: video.videoHeight, fps: inbound?.framesPerSecond,
            framesDecoded: inbound?.framesDecoded, framesPresented: frames,
            captureToPresentationMs: samples.sort((a, b) => a - b), sampleDurationMs: performance.now() - start });
        }, 3000);
        const frame = (_, metadata) => {
          frames++;
          if (typeof metadata.captureTime === "number") {
            samples.push(metadata.presentationTime - metadata.captureTime);
          }
          if (performance.now() - start < 3000) video.requestVideoFrameCallback(frame);
        };
        video.requestVideoFrameCallback(frame);
      })`);
      const { captureToPresentationMs: samples, ...stats } = timing;
      t.diagnostic(nativeLog);
      t.diagnostic(
        JSON.stringify({
          ...stats,
          samples: samples.length,
          medianMs: samples[Math.floor(samples.length / 2)],
          p95Ms: samples[Math.floor(samples.length * 0.95)],
        }),
      );
    } else {
      assert.deepEqual(decoded, [640, 360], nativeLog);
    }
    assert.equal((await desktop.exchange({ op: "unwatch", viewer: 1 })).data.length, 0);
    await desktop.close();
    assert.deepEqual(await exited, [0, null]);
    await browser.value("window.desktopPeer.close()");
  },
);
