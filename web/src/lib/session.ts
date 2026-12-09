import { useEffect, useState } from "react";
import { SESSION_EVENT as EVENT, session } from "./api";

/** Session token in localStorage, kept in React state so the UI follows sign-in and sign-out. */
export function useSession() {
  const [token, setToken] = useState(() => session.get());
  useEffect(() => {
    const on = () => setToken(session.get());
    window.addEventListener(EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);
  return token;
}
