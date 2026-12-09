import { useEffect, useState } from "react";
import { session } from "./api";

const EVENT = "fx-session";

/** Tell every `useSession` that the stored token changed (same tab; `storage` covers other tabs). */
export const notifySession = () => window.dispatchEvent(new Event(EVENT));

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
