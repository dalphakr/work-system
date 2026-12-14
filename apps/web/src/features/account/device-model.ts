import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { Session } from "../../feature";
import { LocalCommandError, localCommand } from "../local/client";
import { inspected } from "../local/composer";
import {
  type PersonalProvider,
  personalModels,
} from "../local/personal-models";
import { isErrorCode } from "./api";

type Harness = "codex" | "claude";
const subscriptionInspection = inspected.extend({
  account: z
    .object({ email: z.string().nullish(), planType: z.string().nullish() })
    .nullish(),
});
export async function inspectSubscription(harness: Harness) {
  return subscriptionInspection.parse(
    await localCommand("local.agent.inspect", { harness }),
  );
}
type Subscription = {
  harness: Harness;
  expectedAccountEmail?: string;
};
type Draft = {
  connectionId: string;
  createdId?: string;
  subscription?: Subscription;
};
type Login = Awaited<ReturnType<typeof personalModels.loginStart>>;
export function useDeviceModel(session: Session) {
  const draft = useRef<Draft | null>(null);
  const login = useRef<Promise<Login> | null>(null);
  const harnessLogin = useRef<Harness | null>(null);
  const harnessCancel = useRef<Promise<unknown> | null>(null);
  const [verification, setVerification] = useState<Login | null>(null);
  const cancelHarnessLogin = useCallback(async () => {
    const activeHarness = harnessLogin.current;
    if (activeHarness) {
      harnessLogin.current = null;
      const request = localCommand("local.agent.cancelSignIn", {
        harness: activeHarness,
        expectedWorkspaceId: session.workspace.id,
        expectedMemberId: session.member.id,
      }).catch((error: unknown) => {
        if (error instanceof LocalCommandError && error.code === "not_found")
          return;
        throw error;
      });
      harnessCancel.current = request;
      try {
        await request;
      } finally {
        if (harnessCancel.current === request) harnessCancel.current = null;
      }
    } else if (harnessCancel.current) {
      await harnessCancel.current;
    }
  }, [session.member.id, session.workspace.id]);
  const cancelLogin = useCallback(async () => {
    await cancelHarnessLogin();
    const start = login.current;
    if (!start) return;
    const attempt = await start.catch(() => null);
    if (attempt) {
      try {
        await personalModels.loginCancel(attempt.loginId);
      } catch (error) {
        if (!(error instanceof LocalCommandError && error.code === "not_found"))
          throw error;
      }
    }
    if (login.current === start) {
      login.current = null;
      setVerification(null);
    }
  }, [cancelHarnessLogin]);
  useEffect(
    () => () => {
      if (draft.current && !draft.current.subscription)
        void personalModels.cancel(draft.current.connectionId).catch(() => {});
      void cancelLogin().catch(() => {});
    },
    [cancelLogin],
  );
  async function preview(input: PersonalProvider, signal: AbortSignal) {
    const old = draft.current;
    if (old && !old.createdId && !old.subscription) {
      await personalModels.cancel(old.connectionId);
      draft.current = null;
    }
    const result = await personalModels.connect(input);
    if (signal.aborted) {
      await personalModels.cancel(result.connectionId);
      signal.throwIfAborted();
    }
    draft.current = { connectionId: result.connectionId };
    return result.models;
  }
  function prepareSubscription(
    connectionId: string,
    harness: Harness,
    email?: string | null,
  ) {
    draft.current = {
      connectionId,
      subscription: { harness, expectedAccountEmail: email ?? undefined },
    };
  }
  async function bindSubscription(
    connectionId: string,
    subscription: Subscription,
    aiModelId: string,
    modelIds: string[],
  ) {
    const result = await localCommand("local.agent.registrations.bindModels", {
      expectedWorkspaceId: session.workspace.id,
      expectedMemberId: session.member.id,
      ...subscription,
      connectionId,
      aiModelId,
      modelIds,
    });
    z.object({ ok: z.literal(true) }).parse(result);
  }
  async function finish(
    create: () => Promise<{ id: string }>,
    update: (id: string) => Promise<unknown>,
    modelIds: string[],
    existingId?: string,
  ) {
    const current = draft.current;
    if (!current)
      throw new Error("Reconnect this model provider on your device.");
    const savedId = existingId ?? current.createdId;
    if (savedId) await update(savedId);
    const productId = savedId ?? (await create()).id;
    if (!existingId) current.createdId = productId;
    if (current.subscription)
      await bindSubscription(
        current.connectionId,
        current.subscription,
        productId,
        modelIds,
      );
    else await personalModels.save(current.connectionId, productId);
    draft.current = null;
  }
  async function signIn(
    signal: AbortSignal,
    pause: (signal: AbortSignal) => Promise<void>,
  ) {
    const start = personalModels.loginStart();
    login.current = start;
    try {
      const result = await start;
      signal.throwIfAborted();
      setVerification(result);
      while (true) {
        const { state } = await personalModels.loginStatus(result.loginId);
        signal.throwIfAborted();
        if (state === "pending") {
          await pause(signal);
          continue;
        }
        login.current = null;
        if (state !== "completed")
          throw new Error("Device sign-in ended. Try again.");
        break;
      }
      signal.throwIfAborted();
      return inspectSubscription("codex");
    } finally {
      if (!signal.aborted) setVerification(null);
    }
  }
  async function signInHarness(harness: Harness, signal: AbortSignal) {
    harnessLogin.current = harness;
    const onAbort = () => {
      void cancelHarnessLogin().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const result = subscriptionInspection.parse(
        await localCommand("local.agent.signIn", {
          harness,
          expectedWorkspaceId: session.workspace.id,
          expectedMemberId: session.member.id,
        }),
      );
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (harnessLogin.current === harness) harnessLogin.current = null;
    }
  }
  async function cancel(removeCreated: (id: string) => Promise<unknown>) {
    await cancelLogin();
    const current = draft.current;
    if (current) {
      if (current.createdId) {
        if (current.subscription) {
          try {
            await bindSubscription(
              current.connectionId,
              current.subscription,
              current.createdId,
              [],
            );
          } catch (error) {
            // Older runtimes cannot have stored a subscription binding.
            if (
              !(
                error instanceof LocalCommandError &&
                error.code === "unknown_command"
              )
            )
              throw error;
          }
        }
        try {
          await removeCreated(current.createdId);
        } catch (error) {
          if (!isErrorCode(error, "not_found")) throw error;
        }
        if (!current.subscription)
          await personalModels.remove(current.createdId);
      }
      if (!current.subscription)
        await personalModels.cancel(current.connectionId);
      draft.current = null;
    }
  }
  return {
    preview,
    prepareSubscription,
    finish,
    signIn,
    signInHarness,
    cancel,
    verification,
  };
}
