import { Outlet, useLocation } from "react-router-dom";
import { WagmiProvider } from "wagmi";
import { RainbowKitAuthenticationProvider, RainbowKitProvider, darkTheme, type Theme } from "@rainbow-me/rainbowkit";
import "@rainbow-me/rainbowkit/styles.css";
import { siweAdapter, wagmiConfig } from "../lib/wallet";
import { useSession } from "../lib/session";
import { BRAND } from "../lib/brand";

// The wallet modal in the site's own colours: Elysium night, aqua action, square-ish corners.
const base = darkTheme({ accentColor: "#6CCBE3", accentColorForeground: "#051114", borderRadius: "small", overlayBlur: "small", fontStack: "system" });
const theme: Theme = {
  ...base,
  colors: {
    ...base.colors,
    modalBackground: "#071619",
    modalBorder: "#1a343c",
    modalText: "#f1efe7",
    modalTextSecondary: "#afc0c2",
    modalTextDim: "#7f979a",
    menuItemBackground: "#0b1d22",
    actionButtonSecondaryBackground: "#10262c",
    actionButtonBorder: "#1a343c",
    actionButtonBorderMobile: "#1a343c",
    closeButtonBackground: "#10262c",
    closeButton: "#afc0c2",
    generalBorder: "#1a343c",
    generalBorderDim: "#10262c",
    modalBackdrop: "rgba(2, 8, 10, 0.72)",
    profileForeground: "#071619",
    profileAction: "#0b1d22",
    profileActionHover: "#10262c",
    connectButtonBackground: "#071619",
    selectedOptionBorder: "#6CCBE3",
    standby: "#C9A06A",
    error: "#E8665C",
  },
  fonts: { body: "'IBM Plex Sans', ui-sans-serif, system-ui, sans-serif" },
  shadows: { ...base.shadows, dialog: "0 24px 80px rgba(0, 0, 0, 0.55)" },
};

function Disclaimer({ Text, Link }: { Text: React.FC<{ children: React.ReactNode }>; Link: React.FC<{ children: React.ReactNode; href: string }> }) {
  return (
    <Text>
      Signing in sends no transaction and costs nothing. By connecting you accept the <Link href="/terms">Terms</Link> and{" "}
      <Link href="/privacy">Privacy notice</Link>.
    </Text>
  );
}

/**
 * Everything wallet lives under /app only, so the marketing pages never load wagmi, viem or the modal.
 * The modal runs the whole sign-in: pick a wallet, then sign the SIWE message, in one place.
 */
export default function WalletRoot() {
  const token = useSession();
  // The treasury Safe page only needs a connected wallet: no sign-in message for its signers.
  const signIn = !useLocation().pathname.startsWith("/app/safe");
  return (
    <WagmiProvider config={wagmiConfig}>
      <RainbowKitAuthenticationProvider adapter={siweAdapter} status={token ? "authenticated" : "unauthenticated"} enabled={signIn}>
        <RainbowKitProvider theme={theme} modalSize="compact" appInfo={{ appName: BRAND.name, learnMoreUrl: "https://ethereum.org/en/wallets/", disclaimer: Disclaimer }}>
          <Outlet />
        </RainbowKitProvider>
      </RainbowKitAuthenticationProvider>
    </WagmiProvider>
  );
}
