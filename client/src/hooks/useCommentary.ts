import { useCallback, useRef, useState } from "react";
import type { CommentaryEntry } from "../types/ball";

export function useCommentary() {
  const [commentaryBySeq, setCommentaryBySeq] = useState<Record<number, CommentaryEntry>>({});
  const lastCommentarySeqRef = useRef<number>(0);

  const ingestCommentaries = useCallback((entries: CommentaryEntry[]) => {
    if (entries.length === 0) {
      return;
    }

    let maxSeq = lastCommentarySeqRef.current;
    for (const entry of entries) {
      if (entry.seq > maxSeq) {
        maxSeq = entry.seq;
      }
    }
    lastCommentarySeqRef.current = maxSeq;

    setCommentaryBySeq((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const entry of entries) {
        const existing = next[entry.seq];
        if (!existing || existing.commentary !== entry.commentary || existing.source !== entry.source) {
          next[entry.seq] = entry;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  return {
    commentaryBySeq,
    lastCommentarySeqRef,
    ingestCommentaries
  };
}
