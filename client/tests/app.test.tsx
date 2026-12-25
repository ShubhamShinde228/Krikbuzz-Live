import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AskMatchPanel } from "../src/components/assistant/AskMatchPanel";
import { ChatPanel } from "../src/components/chat/ChatPanel";
import { LeaderboardCard } from "../src/components/leaderboard/LeaderboardCard";
import { PredictionCard } from "../src/components/predictions/PredictionCard";
import { Scoreboard } from "../src/components/scoreboard/Scoreboard";
import { LoginPage } from "../src/pages/LoginPage";
import { SignupPage } from "../src/pages/SignupPage";
import { ApiError } from "../src/services/api";
import type { AuthUser } from "../src/types/auth";
import type { MatchSummary } from "../src/types/match";

const sampleMatch: MatchSummary = {
  id: "demo",
  title: "India vs Australia — Krikbuzz Demo T20",
  team_a: "India",
  team_b: "Australia",
  format: "T20",
  overs_limit: 20,
  venue: "Bengaluru",
  status: "live",
  batting_team: "India",
  bowling_team: "Australia",
  current_innings: 1,
  runs: 72,
  wickets: 2,
  balls_bowled: 51,
  last_seq: 52,
  target: null,
  result_summary: null,
  overs: "8.3",
  run_rate: 8.47,
  created_at: "2026-12-25T10:00:00.000Z",
  updated_at: "2026-12-25T10:00:00.000Z"
};

const fanUser: AuthUser = {
  id: "fan-1",
  name: "Aarav",
  email: "aarav@example.com",
  role: "fan"
};

describe("Auth pages", () => {
  it("submits login and displays error on failure", async () => {
    const user = userEvent.setup();
    const onLogin = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(401, "Invalid email or password", "INVALID_CREDENTIALS"))
      .mockResolvedValueOnce(undefined);
    const onNavigate = vi.fn();

    render(<LoginPage onLogin={onLogin} onNavigate={onNavigate} />);
    await user.type(screen.getByLabelText(/email/i), "aarav@example.com");
    await user.type(screen.getByLabelText(/password/i), "wrongpassword");
    await user.click(screen.getByRole("button", { name: /log in/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password");

    await user.click(screen.getByRole("button", { name: /log in/i }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("match"));
  });

  it("validates mismatched passwords on signup", async () => {
    const user = userEvent.setup();
    const onSignup = vi.fn();
    render(<SignupPage onSignup={onSignup} onNavigate={vi.fn()} />);

    await user.type(screen.getByLabelText(/^name$/i), "Aarav");
    await user.type(screen.getByLabelText(/email/i), "aarav@example.com");
    await user.type(screen.getByLabelText(/^password$/i), "password123");
    await user.type(screen.getByLabelText(/confirm password/i), "different123");
    await user.click(screen.getByRole("button", { name: /sign up/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Passwords do not match.");
    expect(onSignup).not.toHaveBeenCalled();
  });
});

describe("Scoreboard & Leaderboard", () => {
  it("renders authoritative score, cricket overs, and run rate", () => {
    render(<Scoreboard match={sampleMatch} latestBall={null} />);
    expect(screen.getByTestId("score-display")).toHaveTextContent("72/2");
    expect(screen.getByTestId("overs-display")).toHaveTextContent("8.3");
    expect(screen.getByTestId("run-rate-display")).toHaveTextContent("8.47");
  });

  it("renders empty state and ranked leaderboard rows", () => {
    const { rerender } = render(<LeaderboardCard entries={[]} />);
    expect(screen.getByText(/no predictions yet/i)).toBeInTheDocument();

    rerender(
      <LeaderboardCard
        entries={[
          { rank: 1, user_id: "u1", name: "Alice", total_points: 10, correct_predictions: 1, total_predictions: 1 }
        ]}
      />
    );
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("10")).toBeInTheDocument();
  });
});

describe("PredictionCard", () => {
  it("prompts unauthenticated visitors to log in", async () => {
    const user = userEvent.setup();
    const onRequireLogin = vi.fn();

    render(
      <PredictionCard
        match={sampleMatch}
        latestBall={null}
        user={null}
        token={null}
        onRequireLogin={onRequireLogin}
      />
    );

    await user.click(screen.getByRole("button", { name: /log in to predict/i }));
    expect(onRequireLogin).toHaveBeenCalledOnce();
  });

  it("submits valid prediction and handles duplicate 409", async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            prediction: { id: "1", matchId: "demo", userId: "fan-1", innings: 1, over: 10, bucket: "11+" }
          }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: "Already predicted", code: "DUPLICATE_PREDICTION" }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        )
      );

    render(
      <PredictionCard
        match={sampleMatch}
        latestBall={null}
        user={fanUser}
        token="test-token"
        onRequireLogin={vi.fn()}
      />
    );

    await user.click(screen.getByRole("button", { name: /11\+ runs/i }));
    await user.click(screen.getByRole("button", { name: /submit prediction/i }));
    expect(await screen.findByRole("status")).toHaveTextContent('Locked in "11+"');

    await user.click(screen.getByRole("button", { name: /submit prediction/i }));
    expect(await screen.findByRole("status")).toHaveTextContent("You already predicted this over.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("ChatPanel & AskMatchPanel", () => {
  it("displays 422 moderation rejection and 429 rate limit clearly", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Blocked", code: "MESSAGE_BLOCKED" }), {
          status: 422,
          headers: { "Content-Type": "application/json" }
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Too many", code: "RATE_LIMITED" }), {
          status: 429,
          headers: { "Content-Type": "application/json" }
        })
      );

    render(
      <ChatPanel
        matchId="demo"
        messages={[]}
        user={fanUser}
        token="test-token"
        onMessageAccepted={vi.fn()}
        onRequireLogin={vi.fn()}
      />
    );

    const input = screen.getByLabelText(/^chat message$/i);
    await user.type(input, "Abusive text");
    await user.click(screen.getByRole("button", { name: /send/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/moderation policy/i);

    await user.click(screen.getByRole("button", { name: /send/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/rate limit/i);
  });

  it("submits Ask the Match question and displays backend grounded answer", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ answer: "The top scorer in innings 1 is R. Sharma with 38 runs." }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(<AskMatchPanel matchId="demo" />);
    await user.click(screen.getByRole("button", { name: "Who is the top scorer?" }));
    expect(await screen.findByRole("status")).toHaveTextContent("R. Sharma with 38 runs");
  });
});
