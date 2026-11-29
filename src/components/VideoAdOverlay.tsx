import React, { useEffect, useRef, useState } from "react";
import { X, Volume2, VolumeX } from "lucide-react";
import { firePixels, QUARTILE_EVENTS } from "../services/vast-tracking.mjs";

export interface VastAd {
  id: string;
  system: string;
  title: string;
  mediaUrl: string;
  mediaType: string;
  durationSeconds: number | null;
  skipAfterSeconds: number | null;
  skippable: boolean;
  clickThrough: string | null;
  clickTracking: string[];
  impressions: string[];
  errors: string[];
  events: Record<string, string[]>;
}

interface VideoAdOverlayProps {
  ad: VastAd;
  onFinish: (reason: "complete" | "skip" | "error") => void;
  onClose: () => void;
}

// A linear pre-roll rendered with a plain <video>. No VPAID, no nested frame and
// no ad script runs in this page; the creative is the only third-party media.
const VideoAdOverlay: React.FC<VideoAdOverlayProps> = ({ ad, onFinish, onClose }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fired = useRef(new Set<string>());
  const finished = useRef(false);
  // A ref, not state: the watchdog below is registered once on mount, so a
  // state value captured there would stay false forever and cut a playing ad.
  const playing = useRef(false);
  const [muted, setMuted] = useState(false);

  const track = (event: string) => {
    if (fired.current.has(event)) return;
    fired.current.add(event);
    firePixels(ad.events[event]);
  };

  const finish = (reason: "complete" | "skip" | "error") => {
    if (finished.current) return;
    finished.current = true;
    if (reason === "error") firePixels(ad.errors);
    onFinish(reason);
  };

  useEffect(() => {
    firePixels(ad.impressions);
    const element = videoRef.current;
    if (element) {
      // Browsers may refuse an unmuted autoplay. Muted playback is always
      // allowed, so retry that way instead of dropping the ad entirely; the
      // viewer can unmute with the button in the overlay.
      const retryMuted = () => {
        if (element.muted) {
          finish("error");
          return;
        }
        element.muted = true;
        setMuted(true);
        const retry = element.play();
        if (retry) void retry.catch(() => finish("error"));
      };
      const attempt = element.play();
      if (attempt) void attempt.catch(retryMuted);
    }
    // If the creative never starts, fall through to the video instead of
    // leaving the viewer on a black frame.
    const watchdog = setTimeout(() => { if (!playing.current) finish("error"); }, 6000);
    return () => clearTimeout(watchdog);
    // Ad identity never changes for a mounted overlay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTimeUpdate = () => {
    const element = videoRef.current;
    if (!element) return;
    const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : ad.durationSeconds;
    if (!duration) return;
    const fraction = element.currentTime / duration;
    for (const quartile of QUARTILE_EVENTS) {
      if (fraction >= quartile.fraction) track(quartile.event);
    }
  };

  // The creative is one big link: any click on the player opens the advertiser,
  // so there is no separate skip button to reach for.
  const visit = () => {
    if (!ad.clickThrough) return;
    firePixels(ad.clickTracking);
  };

  // The control in the skip button's old corner does both: it opens the
  // advertiser and then ends the pre-roll exactly like "Skip ad" did, so the
  // viewer is never stuck on a link that leaves the ad running.
  const visitAndContinue = () => {
    visit();
    finish("skip");
  };

  const toggleMute = () => {
    const element = videoRef.current;
    if (!element) return;
    element.muted = !muted;
    setMuted(!muted);
    track(!muted ? "mute" : "unmute");
  };

  return (
    <div
      className="absolute inset-0 z-[6] bg-black"
      role="region"
      aria-label="Advertisement"
      data-ad-overlay=""
    >
      <video
        ref={videoRef}
        data-ad-video=""
        src={ad.mediaUrl}
        className="w-full h-full object-contain"
        playsInline
        autoPlay
        preload="auto"
        muted={muted}
        onPlaying={() => { playing.current = true; track("start"); }}
        onTimeUpdate={handleTimeUpdate}
        onEnded={() => { track("complete"); finish("complete"); }}
        onError={() => finish("error")}
      />

      {ad.clickThrough && (
        <a
          href={ad.clickThrough}
          target="_blank"
          rel="noopener noreferrer"
          onClick={visit}
          aria-label="Visit advertiser"
          data-ad-click=""
          className="absolute inset-0 z-[1] cursor-pointer"
        />
      )}

      <div className="absolute top-0 left-0 right-0 z-[2] flex items-start justify-between p-3" style={{ background: "linear-gradient(to bottom, rgba(0,0,0,0.8), transparent)" }}>
        <span className="rounded px-2 py-1 text-[10px] font-bold uppercase tracking-[0.2em] text-white/90" style={{ background: "rgba(0,0,0,0.6)", border: "1px solid rgba(255,255,255,0.25)" }}>
          Advertisement
        </span>
        <div className="flex items-center gap-2">
          <button type="button" onClick={toggleMute} aria-label={muted ? "Unmute advertisement" : "Mute advertisement"} className="rounded-full p-2 text-white hover:text-yellow-400" style={{ background: "rgba(0,0,0,0.55)" }}>
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <button type="button" onClick={onClose} aria-label="Close video player" className="rounded-full p-2 text-white hover:text-yellow-400" style={{ background: "rgba(0,0,0,0.55)" }}>
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="absolute bottom-0 left-0 right-0 z-[2] flex flex-wrap items-center justify-between gap-3 p-3" style={{ background: "linear-gradient(to top, rgba(0,0,0,0.85), transparent)" }}>
        {ad.clickThrough ? (
          <span className="rounded-full px-3 py-2 text-[11px] font-semibold text-white/85" style={{ background: "rgba(0,0,0,0.7)" }}>
            Click anywhere to visit
          </span>
        ) : <span />}
        {/* The visit link sits where the skip button used to be, in the same
            pill shape the skip control had. */}
        {ad.clickThrough ? (
          <a
            href={ad.clickThrough}
            target="_blank"
            rel="noopener noreferrer"
            onClick={visitAndContinue}
            data-ad-skip-slot=""
            className="rounded-full px-4 py-2 text-xs font-bold text-black"
            style={{ background: "linear-gradient(135deg, #c9a84c, #f0d080)", border: "1px solid rgba(255,255,255,0.4)" }}
          >
            {ad.title ? `Visit ${ad.title}` : "Visit advertiser"}
          </a>
        ) : null}
      </div>
    </div>
  );
};

export default VideoAdOverlay;
