// Daily caps, per person per day. They reset at midnight in the brand's time zone.
export const DAILY_CAPS = { cloudTurns: 20, images: 3, voiceNotes: 10 } as const;

export type DailyCapKind = keyof typeof DAILY_CAPS;

export const CAP_COPY: Record<DailyCapKind, string> = {
  cloudTurns: `You've used today's ${DAILY_CAPS.cloudTurns} harpy messages. Studio can keep drafting with the local writer on your computer. More messages tomorrow.`,
  images: `You've used today's ${DAILY_CAPS.images} images. More tomorrow.`,
  voiceNotes: `You've used today's ${DAILY_CAPS.voiceNotes} voice notes. Type your message instead, or try tomorrow.`,
};
