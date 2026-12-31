"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { loadEmojiManifest } from "@/lib/load-emojis";

type FloatingEmoji = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  scale: number;
  phase: number;
};

interface FloatingEmojisProps {
  paused?: boolean;
}

const MOBILE_MAX_EMOJIS = 7;

export default function FloatingEmojis({ paused = false }: FloatingEmojisProps) {
  const [emojiImages, setEmojiImages] = useState<string[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    let cancelled = false;

    loadEmojiManifest()
      .then((images) => {
        if (cancelled) return;
        const isCompact =
          /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
          window.innerWidth < 640;
        setEmojiImages(isCompact ? images.slice(0, MOBILE_MAX_EMOJIS) : images);
      })
      .catch((error) => {
        console.error("Emoji manifest load failed:", error);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const elements = Array.from(
      containerRef.current?.children ?? []
    ) as HTMLElement[];
    if (elements.length === 0) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let frameId = 0;
    let previousTime = 0;
    const pointer = { x: -9999, y: -9999 };
    const emojis: FloatingEmoji[] = Array.from({ length: elements.length }, (_, idx) => {
      const scale = [0.65, 1, 1.3][idx % 3];
      const emoji: FloatingEmoji = {
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.14 * scale,
        vy: (Math.random() - 0.5) * 0.14 * scale,
        scale,
        phase: Math.random() * Math.PI * 2,
      };
      // Set constant opacity once instead of mutating style every animation frame
      elements[idx].style.opacity = (0.35 + scale * 0.55).toFixed(2);
      return emoji;
    });

    const onResize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
    };
    const onMouseMove = (event: MouseEvent) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) return;
      pointer.x = touch.clientX;
      pointer.y = touch.clientY;
    };
    const onTouchEnd = () => {
      pointer.x = -9999;
      pointer.y = -9999;
    };

    const startLoop = () => {
      if (frameId !== 0 || document.hidden) return;
      previousTime = performance.now();
      frameId = requestAnimationFrame(animate);
    };

    const stopLoop = () => {
      if (frameId !== 0) {
        cancelAnimationFrame(frameId);
        frameId = 0;
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    const animate = (time: number) => {
      frameId = requestAnimationFrame(animate);
      if (pausedRef.current) {
        previousTime = time;
        return;
      }

      const delta = Math.min(time - previousTime, 32);
      previousTime = time;
      const seconds = time * 0.001;
      const driftX = Math.cos((seconds * Math.PI) / 60) * 0.0022;
      const driftY = Math.sin((seconds * Math.PI) / 60) * 0.0022;

      for (let i = 0; i < emojis.length; i++) {
        const emoji = emojis[i];
        const element = elements[i];

        emoji.vx += driftX * emoji.scale;
        emoji.vy += driftY * emoji.scale;

        const dx = emoji.x - pointer.x;
        const dy = emoji.y - pointer.y;
        const distanceSquared = dx * dx + dy * dy;
        if (distanceSquared < 22500 && distanceSquared > 0) {
          emoji.vx += dx * 0.00045;
          emoji.vy += dy * 0.00045;
        }

        emoji.vx *= 0.986;
        emoji.vy *= 0.986;
        emoji.x += emoji.vx * delta;
        emoji.y += emoji.vy * delta;

        if (emoji.x > width + 110) emoji.x = -110;
        else if (emoji.x < -110) emoji.x = width + 110;
        if (emoji.y > height + 110) emoji.y = -110;
        else if (emoji.y < -110) emoji.y = height + 110;

        const wobbleX = Math.sin(seconds * 0.75 + emoji.phase) * 5 * emoji.scale;
        const wobbleY = Math.cos(seconds * 0.6 + emoji.phase + 0.5) * 5 * emoji.scale;
        const rotation = Math.sin(seconds * 0.65 + emoji.phase + 1) * 14;

        element.style.transform = `translate3d(${(emoji.x + wobbleX) | 0}px,${(emoji.y + wobbleY) | 0}px,0) scale(${emoji.scale}) rotate(${rotation.toFixed(1)}deg)`;
      }
    };

    window.addEventListener("resize", onResize);
    window.addEventListener("mousemove", onMouseMove, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);

    startLoop();

    return () => {
      stopLoop();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [emojiImages]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="ambient-emojis pointer-events-none absolute inset-0 z-0 overflow-hidden contain-strict"
      style={{ isolation: "isolate" }}
    >
      {emojiImages.map((src, index) => (
        <div
          key={src}
          className="absolute left-0 top-0 h-[84px] w-[84px] will-change-transform"
        >
          <Image
            src={`/${src}`}
            alt=""
            width={96}
            height={96}
            className="h-full w-full object-contain"
            priority={index < 3}
          />
        </div>
      ))}
    </div>
  );
}
