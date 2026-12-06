"use client";

import { useEffect, useRef, useState } from "react";
import { Note01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import styles from "./AssistantChat.module.css";

/* The personal assistant card: Tensor sends Bola the meeting rundown and Bola
   thanks it. The messages arrive one after another the first time the card
   scrolls into view. */

export function AssistantChat() {
  const panelRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setShown(true);
          observer.disconnect();
        }
      },
      { threshold: 0.4 },
    );
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={`${styles.chat} ${shown ? styles.shown : ""}`} ref={panelRef}>
      <div className={`${styles.attachment} ${styles.step1}`}>
        <span className={styles.attachmentIcon}>
          <HugeiconsIcon icon={Note01Icon} size={18} strokeWidth={1.75} />
        </span>
        <span>
          <span className={styles.attachmentTitle}>Product sync notes</span>
          <span className={styles.attachmentMeta}>Meeting summary</span>
        </span>
      </div>
      <p className={`${styles.bubble} ${styles.step2}`}>
        Hey Bola, here&apos;s the rundown of how the meeting went. Ada signed off on the <strong>launch for the 14th</strong>,
        pricing moves to next week, and I&apos;ve put both on your calendar.
      </p>
      <p className={`${styles.reply} ${styles.step3}`}>Thank you, Tensor, that was helpful.</p>
    </div>
  );
}
