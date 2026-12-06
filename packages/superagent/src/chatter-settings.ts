import type { Chatter, Settings } from "./settings.js";

export const CHATTER_DEFAULTS: Chatter = {
  chats: [],
  everywhere: false,
  off: [],
  persona: "",
  model: null,
  lullSeconds: 90,
  considerMinutes: 10,
  perHour: 2
};

export const chatterOf = (settings: Pick<Settings, "chatter">): Chatter =>
  settings.chatter ?? CHATTER_DEFAULTS;

/** The hour of `at` in `timeZone`, 0–23. */
const hourIn = (at: number, timeZone: string): number =>
  Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(at));

/** Whether `at` falls in the quiet hours, which may run past midnight. */
export function quietAt(chatter: Pick<Chatter, "quiet">, at: number): boolean {
  const { quiet } = chatter;
  if (!quiet || quiet.from === quiet.to) return false;
  const hour = hourIn(at, quiet.timeZone);
  return quiet.from < quiet.to ? hour >= quiet.from && hour < quiet.to : hour >= quiet.from || hour < quiet.to;
}
