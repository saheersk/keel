import { useAuth } from "../hooks/useAuth";

export function LoginForm() {
  const auth = useAuth();
  return <div className="loginform" />;
}
