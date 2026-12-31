import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_CONSECUTIVE_ERRORS, nextDelayMs, type ScreenState } from "../../lib/quoteStatusPolling";
import { checkQuoteStatus, type QuoteStatus } from "../../services/quoteStatusService";

/**
 * Polls the read-only quote status endpoint for the confirmation screen.
 *
 * - One check at a time; the first runs immediately.
 * - Every 5 s for 2 minutes, then every 10 s, stopping at 10 minutes from
 *   submission ("timeout").
 * - No checks while the tab is hidden; one check as soon as it is visible again.
 * - Stops for good on any final state, after 3 consecutive failures ("error"),
 *   and when the screen closes (unmount aborts any request in flight).
 *
 * Closing the screen only stops these reads: pricing, the quote email and
 * ticket creation run server-side and never depend on this page.
 */
export function useQuoteStatus(statusToken: string | null | undefined, submittedAt: number) {
  const [screen, setScreen] = useState<ScreenState>(statusToken ? "in_progress" : "unavailable");
  const [status, setStatus] = useState<QuoteStatus | null>(null);
  const [checking, setChecking] = useState(false);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const stopped = useRef(!statusToken);
  const inFlight = useRef(false);
  const waitingForVisible = useRef(false);
  const errors = useRef(0);
  // Bumped whenever the screen closes (or React re-mounts it in development),
  // so a check from an earlier mount can never update this screen or block the next check.
  const generation = useRef(0);
  const runRef = useRef<() => void>(() => {});

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const stop = useCallback(() => {
    stopped.current = true;
    clearTimer();
  }, []);

  const schedule = useCallback(() => {
    clearTimer();
    if (stopped.current) return;
    if (typeof document !== "undefined" && document.hidden) {
      waitingForVisible.current = true;
      return;
    }
    const delay = nextDelayMs(Date.now() - submittedAt);
    if (delay == null) {
      setScreen("timeout");
      stop();
      return;
    }
    timer.current = setTimeout(() => runRef.current(), delay);
  }, [stop, submittedAt]);

  const run = useCallback(async () => {
    if (stopped.current || !statusToken || inFlight.current) return;
    if (typeof document !== "undefined" && document.hidden) {
      waitingForVisible.current = true;
      return;
    }
    const gen = generation.current;
    inFlight.current = true;
    setChecking(true);
    const ac = new AbortController();
    controller.current = ac;
    try {
      const { outcome, status: next } = await checkQuoteStatus(statusToken, ac.signal);
      if (stopped.current || gen !== generation.current) return; // the screen closed while this check was running
      if (outcome.kind === "state") {
        errors.current = 0;
        if (next) setStatus(next);
        if (outcome.state === "in_progress") {
          setScreen((s) => (s === "timeout" ? s : "in_progress"));
          schedule();
        } else {
          setScreen(outcome.state);
          stop();
        }
      } else if (outcome.kind === "retryable") {
        errors.current += 1;
        if (errors.current >= MAX_CONSECUTIVE_ERRORS) {
          setScreen("error");
          stop();
        } else {
          schedule();
        }
      } else {
        setScreen("error");
        stop();
      }
    } catch {
      // Aborted because the screen closed: nothing to do.
    } finally {
      if (gen === generation.current) {
        inFlight.current = false;
        setChecking(false);
      }
    }
  }, [schedule, statusToken, stop]);

  runRef.current = run;

  // Start once, and stop for good when the screen closes.
  useEffect(() => {
    if (!statusToken) return;
    stopped.current = false;
    void runRef.current();
    return () => {
      stopped.current = true;
      generation.current += 1;
      inFlight.current = false;
      clearTimer();
      controller.current?.abort();
    };
  }, [statusToken]);

  // Resume when the customer comes back to the tab.
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden || stopped.current || !waitingForVisible.current) return;
      waitingForVisible.current = false;
      void runRef.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  /** Manual "Check again" / "Try again": one fresh check, then the normal schedule (or timeout). */
  const retry = useCallback(() => {
    if (!statusToken || inFlight.current) return;
    errors.current = 0;
    stopped.current = false;
    setScreen((s) => (s === "error" ? "in_progress" : s));
    void runRef.current();
  }, [statusToken]);

  return { screen, status, checking, retry };
}
