// VAY-2747: the password rules under "Confirm password", as approved on the design page (version 2).
// The length and match lines tick green while typing; the other two can only be checked by WorkOS,
// so they stay as advice. WorkOS on production: 10+ characters, strength 3/4, no breached passwords.

export const PASSWORD_MIN_LENGTH = 10;

export type PasswordChecklistCopy = {
  minLength: string;
  match: string;
  hardToGuess: string;
  notLeaked: string;
  /** Read out by screen readers after a line that is met or not. */
  met: string;
  notMet: string;
};

export function passwordMeetsLength(password: string): boolean {
  return password.length >= PASSWORD_MIN_LENGTH;
}

export function passwordsMatch(password: string, confirmPassword: string): boolean {
  return password.length > 0 && password === confirmPassword;
}

type LineState = "met" | "unmet" | "advice";

export default function PasswordChecklist({
  id,
  password,
  confirmPassword,
  showUnmet,
  copy,
}: {
  id: string;
  password: string;
  confirmPassword: string;
  /** After a send with unmet lines: those lines turn red. */
  showUnmet: boolean;
  copy: PasswordChecklistCopy;
}) {
  const lines: { text: string; state: LineState }[] = [
    { text: copy.minLength, state: passwordMeetsLength(password) ? "met" : "unmet" },
    { text: copy.match, state: passwordsMatch(password, confirmPassword) ? "met" : "unmet" },
    { text: copy.hardToGuess, state: "advice" },
    { text: copy.notLeaked, state: "advice" },
  ];
  return (
    <ul id={id} className="-mt-1 grid gap-1 text-[13px] leading-snug text-gray-500">
      {lines.map(({ text, state }) => {
        const tone =
          state === "met"
            ? "text-green-600"
            : state === "unmet" && showUnmet
              ? "text-red-600"
              : "text-gray-500";
        return (
          <li key={text} className={`flex items-start gap-2 ${tone}`} data-state={state}>
            <LineIcon state={state} failed={showUnmet} />
            <span>
              {text}
              {state !== "advice" && (
                <span className="sr-only">: {state === "met" ? copy.met : copy.notMet}</span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function LineIcon({ state, failed }: { state: LineState; failed: boolean }) {
  const common = "mt-0.5 h-3.5 w-3.5 flex-none";
  if (state === "met") {
    return (
      <svg
        className={common}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M3.5 8.5l3 3 6-7" />
      </svg>
    );
  }
  if (state === "unmet" && failed) {
    return (
      <svg
        className={common}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      </svg>
    );
  }
  return (
    <svg className={`${common} text-gray-400`} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="2.5" fill="currentColor" />
    </svg>
  );
}
