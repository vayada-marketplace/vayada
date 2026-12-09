/** VAY-2162: a partner commission as people write it: "15", not the stored "15.0000". */
export function commissionRateText(rate: string | null | undefined): string {
  if (!rate) return "";
  return /^\d+\.\d+$/.test(rate) ? rate.replace(/\.?0+$/, "") : rate;
}
