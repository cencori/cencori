"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Mic01Icon,
  Note01Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import styles from "./AssistantChat.module.css";

/* The personal assistant card: Tensor sends Bola the meeting rundown and Bola
   thanks it. The messages arrive one after another the first time the card
   scrolls into view, over a sunset sky. Below is a message field: what the visitor sends shows up
   as their own message, and Tensor acknowledges it. */

type Sent = { from: "user" | "tensor"; text: string };

export function AssistantChat() {
  const panelRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState<Sent[]>([]);
  const messagesRef = useRef<HTMLDivElement>(null);
  const replyTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(replyTimer.current), []);

  // Keep the newest message in view.
  useEffect(() => {
    const messages = messagesRef.current;
    if (messages) messages.scrollTop = messages.scrollHeight;
  }, [sent]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    setSent((list) => [...list, { from: "user", text }]);
    window.clearTimeout(replyTimer.current);
    replyTimer.current = window.setTimeout(() => {
      setSent((list) => [
        ...list,
        { from: "tensor", text: "On it. I'll let you know when it's done." },
      ]);
    }, 700);
  };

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
    <div className={styles.sky} ref={panelRef}>
      <div className={`${styles.chat} ${shown ? styles.shown : ""}`}>
        <div className={styles.messages} ref={messagesRef}>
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
            Hey Bola, here&apos;s the rundown of how the meeting went. Ada
            signed off on the <strong>launch for the 14th</strong>, pricing
            moves to next week, and I&apos;ve put both on your calendar.
          </p>
          <p className={`${styles.reply} ${styles.step3}`}>
            Thank you, Tensor, that was helpful.
          </p>
          {sent.map((message, i) => (
            <p
              className={message.from === "user" ? styles.reply : styles.bubble}
              key={i}
            >
              {message.text}
            </p>
          ))}
        </div>

        <form
          className={`${styles.composer} ${styles.step3}`}
          onSubmit={onSubmit}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className={styles.composerIcon}
            icon={PlusSignIcon}
            size={18}
            strokeWidth={1.75}
          />
          <input
            aria-label="Message Tensor"
            className={styles.input}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Message Tensor"
            value={draft}
          />
          <HugeiconsIcon
            aria-hidden="true"
            className={styles.composerIcon}
            icon={Mic01Icon}
            size={18}
            strokeWidth={1.75}
          />
        </form>
      </div>
    </div>
  );
}
