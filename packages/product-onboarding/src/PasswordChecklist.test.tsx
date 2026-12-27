import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it } from "vitest";
import PasswordChecklist from "./PasswordChecklist";

const copy = {
  minLength: "At least 10 characters",
  match: "Both passwords match",
  hardToGuess: "Hard to guess",
  notLeaked: "Not from a leak",
  met: "done",
  notMet: "not yet",
};

function states(password: string, confirmPassword: string, showUnmet = false) {
  let view: ReactTestRenderer;
  act(() => {
    view = create(
      <PasswordChecklist
        id="rules"
        password={password}
        confirmPassword={confirmPassword}
        showUnmet={showUnmet}
        copy={copy}
      />,
    );
  });
  const lines = view!.root.findAllByType("li").map((li) => ({
    state: li.props["data-state"],
    red: String(li.props.className).includes("text-red-600"),
    green: String(li.props.className).includes("text-green-600"),
  }));
  act(() => view!.unmount());
  return lines;
}

describe("PasswordChecklist (VAY-2747)", () => {
  it("ticks length at 10 characters and the match line when both are equal", () => {
    expect(states("short", "").map((line) => line.state)).toEqual([
      "unmet",
      "unmet",
      "advice",
      "advice",
    ]);
    const met = states("lantern-otter", "lantern-otter");
    expect(met.slice(0, 2)).toEqual([
      { state: "met", red: false, green: true },
      { state: "met", red: false, green: true },
    ]);
    expect(states("", "")[1].state).toBe("unmet");
  });

  it("turns only the unmet lines red after a send", () => {
    const lines = states("lantern-otter", "lantern", true);
    expect(lines.map((line) => line.red)).toEqual([false, true, false, false]);
  });
});
