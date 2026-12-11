import { isOwnerEmail } from "@/lib/allowlist";
import { localDayKey, secondsUntilLocalMidnight } from "@/lib/caps/day";
import { CAP_COPY, DAILY_CAPS, type DailyCapKind } from "@/lib/caps/limits";
import { getBrandSettings } from "@/lib/db/brands";
import { getUserEmail } from "@/lib/db/users";
import { getRedis } from "@/lib/redis";
import { isValidTimeZone } from "@/lib/time-zone";

export type DailyCapResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string; readonly retryAfter: number };

type DailyCapInput = {
  readonly kind: DailyCapKind;
  readonly userId: string;
  readonly brandId: string;
  readonly email?: string | null;
  readonly now?: Date;
};

const OK: DailyCapResult = { ok: true };

async function isExempt(input: DailyCapInput): Promise<boolean> {
  const email = input.email ?? (await getUserEmail(input.userId));

  return isOwnerEmail(email);
}

async function brandTimeZone(brandId: string): Promise<string> {
  const settings = await getBrandSettings(brandId);

  return settings && isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
}

// Checks and, when `spend` is true, counts one use of a daily cap.
async function check(input: DailyCapInput, spend: boolean): Promise<DailyCapResult> {
  const client = getRedis();

  if (!client || (await isExempt(input))) {
    return OK;
  }

  const now = input.now ?? new Date();
  const timeZone = await brandTimeZone(input.brandId);
  const untilMidnight = secondsUntilLocalMidnight(now, timeZone);
  const key = `cap:${input.kind}:${input.userId}:${localDayKey(now, timeZone)}`;
  const limit = DAILY_CAPS[input.kind];
  let count: number;

  if (spend) {
    count = await client.incr(key);

    if (count === 1) {
      await client.expire(key, untilMidnight + 3600);
    }

    // Spending the last allowed use is fine; only going past the limit refuses.
    if (count <= limit) {
      return OK;
    }
  } else {
    count = Number((await client.get(key)) ?? 0);

    if (count < limit) {
      return OK;
    }
  }

  return { ok: false, message: CAP_COPY[input.kind], retryAfter: untilMidnight };
}

export function spendDailyCap(input: DailyCapInput): Promise<DailyCapResult> {
  return check(input, true);
}

export function peekDailyCap(input: DailyCapInput): Promise<DailyCapResult> {
  return check(input, false);
}
