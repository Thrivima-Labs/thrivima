/** Contract C8 (plan section 4.2): times, plurals, lengths and plain-language errors. */
export { absoluteTime, relativeTime, type TimeFormatOptions, type TimeInput } from "./time";
export { formatLength, formatMass, formatVolume, plural, type LengthUnit } from "./numbers";
export {
  errorInfo, friendlyError, isAbortError,
  type ErrorInfo, type FriendlyErrorOverrides, type FriendlyMessage, type ServerErrorCode,
} from "./errors";
export { uiLocale } from "./locale";
