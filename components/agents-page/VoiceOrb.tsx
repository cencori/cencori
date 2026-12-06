"use client";

import { useState } from "react";
import { Mic01Icon, StopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import styles from "./VoiceOrb.module.css";

/* The voice agent card: Tensor as a soft, slowly shifting gradient orb with a mic
   button at its base. Pressing the mic makes the orb listen (it swells and moves
   faster); pressing again stops. A small row below names the agent and shows
   the Voice / Chat switch. Nothing is recorded: it only shows the idea. */

export function VoiceOrb() {
  const [listening, setListening] = useState(false);

  return (
    <div className={styles.panel}>
      <div className={styles.stage}>
        <div className={`${styles.orb} ${listening ? styles.listening : ""}`} aria-hidden="true">
          <div className={styles.swirl} />
          <div className={styles.grain} />
        </div>
        <button
          aria-label={listening ? "Stop talking to Tensor" : "Talk to Tensor"}
          aria-pressed={listening}
          className={styles.mic}
          onClick={() => setListening((on) => !on)}
          type="button"
        >
          <HugeiconsIcon icon={listening ? StopIcon : Mic01Icon} size={18} strokeWidth={2} />
        </button>
      </div>

      <div className={styles.bar}>
        <span className={styles.agent}>
          <span aria-hidden="true" className={styles.dot} />
          Tensor
        </span>
        <span className={styles.modes}>
          <span className={styles.modeOn}>Voice</span>
          <span className={styles.mode}>Chat</span>
        </span>
      </div>
    </div>
  );
}
