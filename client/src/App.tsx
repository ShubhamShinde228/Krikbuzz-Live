import { useState } from "react";
import { useAuth } from "./hooks/useAuth";
import { LoginPage } from "./pages/LoginPage";
import { MatchPage } from "./pages/MatchPage";
import { SignupPage } from "./pages/SignupPage";

export type AppPage = "match" | "login" | "signup";

export function App() {
  const [page, setPage] = useState<AppPage>("match");
  const { user, token, login, signup, logout } = useAuth();

  if (page === "login") {
    return <LoginPage onLogin={login} onNavigate={setPage} />;
  }

  if (page === "signup") {
    return <SignupPage onSignup={signup} onNavigate={setPage} />;
  }

  return (
    <MatchPage
      user={user}
      token={token}
      onNavigate={setPage}
      onLogout={logout}
    />
  );
}

export default App;
