import { useRef, useEffect, useState } from "react";
import { Camera, Mic, AlertTriangle } from "lucide-react";

export const ProctorCamera = ({
  socket,
  attemptId,
  sessionId,
  strikes = 0,
  maxStrikes = 3,
  includeDiagnostics = false,
}) => {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const [mediaError, setMediaError] = useState("");
  const [audioLevel, setAudioLevel] = useState(0);
  const audioLevelRef = useRef(0);
  const peakAudioLevelRef = useRef(0);
  const socketRef = useRef(socket);
  const includeDiagnosticsRef = useRef(includeDiagnostics);

  useEffect(() => {
    socketRef.current = socket;
  }, [socket]);

  useEffect(() => {
    includeDiagnosticsRef.current = includeDiagnostics;
  }, [includeDiagnostics]);

  useEffect(() => {
    let isMounted = true;
    let stream = null;
    let frameInterval = null;
    let audioContext = null;
    let analyser = null;
    let animFrame = null;
    let isCapturingAudio = true;

    const startMediaCapture = async () => {
      try {
        const acquiredStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { max: 15 } },
          audio: true,
        });

        if (!isMounted) {
          acquiredStream.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = acquiredStream;

        // Report unexpected live hardware disconnects cleanly (detached before teardown)
        acquiredStream.getVideoTracks().forEach((track) => {
          track.onended = () => {
            if (!isMounted) return;
            setMediaError("Camera feed interrupted");
            const liveSocket = socketRef.current;
            if (liveSocket?.connected) {
              liveSocket.emit("client_incident", {
                attemptId,
                sessionId,
                incidentType: "camera_interruption",
                details: { reason: "video_track_ended", timestamp: Date.now() },
              });
            }
          };
        });
        acquiredStream.getAudioTracks().forEach((track) => {
          track.onended = () => {
            if (!isMounted) return;
            const liveSocket = socketRef.current;
            if (liveSocket?.connected) {
              liveSocket.emit("client_incident", {
                attemptId,
                sessionId,
                incidentType: "microphone_interruption",
                details: { reason: "audio_track_ended", timestamp: Date.now() },
              });
            }
          };
        });

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
        setMediaError("");

        // Setup Audio Analyser for VU Meter
        try {
          audioContext = new (window.AudioContext || window.webkitAudioContext)();
          analyser = audioContext.createAnalyser();
          const source = audioContext.createMediaStreamSource(stream);
          source.connect(analyser);
          analyser.fftSize = 64;
          const dataArray = new Uint8Array(analyser.frequencyBinCount);

          const updateVolume = () => {
            analyser.getByteFrequencyData(dataArray);
            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
              sum += dataArray[i];
            }
            const average = sum / dataArray.length;
            const currentVol = Math.min(100, Math.round((average / 128) * 100));
            setAudioLevel(currentVol);
            audioLevelRef.current = currentVol;
            if (currentVol > peakAudioLevelRef.current) {
              peakAudioLevelRef.current = currentVol;
            }
            animFrame = requestAnimationFrame(updateVolume);
          };
          updateVolume();
        } catch (audioErr) {
          console.warn("Audio meter setup skipped:", audioErr);
        }

        // Setup Independent Audio Slices (every 2.5s with complete standalone headers)
        try {
          const supportedTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg", ""];
          let selectedMimeType = "";
          for (const t of supportedTypes) {
            if (!t || (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t))) {
              selectedMimeType = t;
              break;
            }
          }

          const audioTracks = stream.getAudioTracks();
          const audioStream = audioTracks.length > 0 ? new MediaStream(audioTracks) : null;

          const recordNextSlice = () => {
            if (!isCapturingAudio || !audioStream || audioStream.getAudioTracks().length === 0) return;
            try {
              const rec = selectedMimeType
                ? new MediaRecorder(audioStream, { mimeType: selectedMimeType })
                : new MediaRecorder(audioStream);
              mediaRecorderRef.current = rec;

              rec.ondataavailable = (e) => {
                const liveSocket = socketRef.current;
                const slicePeak = Math.max(audioLevelRef.current, peakAudioLevelRef.current);
                peakAudioLevelRef.current = 0;
                if (e.data && e.data.size > 0 && liveSocket && liveSocket.connected) {
                  const reader = new FileReader();
                  reader.onloadend = () => {
                    const base64Audio = reader.result.split(",")[1];
                    liveSocket.emit("audio_chunk", {
                      attemptId,
                      sessionId,
                      audioBase64: base64Audio,
                      audioLevel: slicePeak,
                      timestamp: Date.now(),
                    });
                  };
                  reader.readAsDataURL(e.data);
                }
              };

              rec.start();
              setTimeout(() => {
                if (rec.state === "recording") {
                  try {
                    rec.stop();
                  } catch {
                    /* ignore stop race */
                  }
                }
                if (isCapturingAudio) {
                  recordNextSlice();
                }
              }, 2500);
            } catch (recErr) {
              console.warn("MediaRecorder slice error:", recErr);
              if (isCapturingAudio) {
                setTimeout(recordNextSlice, 2500);
              }
            }
          };

          recordNextSlice();
        } catch (recErr) {
          console.warn("MediaRecorder audio slice init error:", recErr);
        }

        // Setup Canvas Snapshot Interval (2.0 FPS = every 500ms at 640x480)
        let frameIndex = 0;
        frameInterval = setInterval(() => {
          const liveSocket = socketRef.current;
          if (!videoRef.current || !canvasRef.current || !liveSocket || !liveSocket.connected) return;

          const video = videoRef.current;
          const canvas = canvasRef.current;
          const ctx = canvas.getContext("2d");

          if (video.videoWidth > 0 && video.videoHeight > 0) {
            canvas.width = 640;
            canvas.height = 480;
            ctx.drawImage(video, 0, 0, 640, 480);

            const frameBase64 = canvas.toDataURL("image/jpeg", 0.65);

            liveSocket.emit("media_frame", {
              attemptId,
              sessionId,
              frameBase64,
              frameIndex: frameIndex++,
              timestamp: Date.now(),
              ...(import.meta.env.DEV && includeDiagnosticsRef.current
                ? { includeDiagnostics: true }
                : {}),
            });
          }
        }, 500);
      } catch (err) {
        console.error("Camera & Mic capture error:", err);
        setMediaError("Camera/Mic access denied");
      }
    };

    startMediaCapture();

    return () => {
      isMounted = false;
      isCapturingAudio = false;
      if (frameInterval) clearInterval(frameInterval);
      if (animFrame) cancelAnimationFrame(animFrame);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          /* ignore stop race */
        }
      }
      if (stream) {
        stream.getTracks().forEach((track) => {
          track.onended = null;
          track.stop();
        });
      }
      if (audioContext && audioContext.state !== "closed") {
        audioContext.close().catch(() => {});
      }
    };
  }, [attemptId, sessionId]);

  return (
    <div
      className="proctor-camera-widget"
      style={{
        background: "#ffffff",
        border: `1.5px solid ${strikes > 0 ? "var(--warning)" : "var(--border-strong)"}`,
        borderRadius: "var(--radius-lg)",
        overflow: "hidden",
        boxShadow: "var(--shadow-lg)",
        transition: "border-color var(--transition-normal), box-shadow var(--transition-normal)",
      }}
    >
      {/* Hidden offscreen canvas for snapshot generation */}
      <canvas ref={canvasRef} style={{ display: "none" }} />

      {/* Video Container */}
      <div style={{ position: "relative", width: "100%", height: "148px", background: "#0f172a" }}>
        <video
          ref={videoRef}
          muted
          playsInline
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            transform: "scaleX(-1)",
          }}
        />

        {/* Live Proctoring Badge */}
        <div
          style={{
            position: "absolute",
            top: "8px",
            left: "8px",
            background: "rgba(15, 23, 42, 0.82)",
            padding: "3px 8px",
            borderRadius: "var(--radius-full)",
            display: "flex",
            alignItems: "center",
            gap: "5px",
            fontSize: "0.66rem",
            fontWeight: 700,
            color: mediaError ? "#fca5a5" : "#6ee7b7",
          }}
        >
          <span
            style={{
              width: "6px",
              height: "6px",
              borderRadius: "50%",
              background: mediaError ? "#ef4444" : "#10b981",
            }}
          />
          {mediaError ? "NO MEDIA" : "PROCTORED"}
        </div>

        {/* Strike Indicator */}
        <div
          style={{
            position: "absolute",
            top: "8px",
            right: "8px",
            background: strikes > 0 ? "rgba(220, 38, 38, 0.94)" : "rgba(15, 23, 42, 0.82)",
            color: "#ffffff",
            padding: "3px 8px",
            borderRadius: "var(--radius-full)",
            fontSize: "0.66rem",
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            gap: "4px",
          }}
        >
          <AlertTriangle size={11} />
          {strikes} / {maxStrikes} STRIKES
        </div>
      </div>

      {/* Bottom Sensor Panel */}
      <div
        style={{
          padding: "8px 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: "0.75rem",
          color: "var(--text-secondary)",
          borderTop: "1px solid var(--border-subtle)",
          background: "#ffffff",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "5px", fontWeight: 600 }}>
          <Camera size={13} color="var(--brand-primary)" />
          <span>Vision Monitor</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
          <Mic
            size={13}
            color={
              audioLevel > 24
                ? "var(--danger)"
                : audioLevel > 12
                ? "var(--warning)"
                : "var(--success)"
            }
          />
          <div
            style={{
              width: "38px",
              height: "6px",
              background: "var(--bg-secondary)",
              borderRadius: "3px",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${audioLevel}%`,
                height: "100%",
                background:
                  audioLevel > 24
                    ? "var(--danger)"
                    : audioLevel > 12
                    ? "var(--warning)"
                    : "var(--success)",
                transition: "width 0.1s ease-out",
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
