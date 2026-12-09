import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import Home from "./pages/Home";

const Models = lazy(() => import("./pages/Models"));
const Gpus = lazy(() => import("./pages/Gpus"));
const Gallery = lazy(() => import("./pages/Gallery"));
const Developers = lazy(() => import("./pages/Developers"));
const Token = lazy(() => import("./pages/Token"));
const Pricing = lazy(() => import("./pages/Pricing"));
const Ledger = lazy(() => import("./pages/Ledger"));
const Roadmap = lazy(() => import("./pages/Roadmap"));
const Contracts = lazy(() => import("./pages/Contracts"));
const Docs = lazy(() => import("./pages/Docs"));
const Terms = lazy(() => import("./pages/Legal").then((m) => ({ default: m.Terms })));
const Privacy = lazy(() => import("./pages/Legal").then((m) => ({ default: m.Privacy })));
const WalletRoot = lazy(() => import("./components/WalletRoot"));
const Forge = lazy(() => import("./pages/app/Forge"));
const Outputs = lazy(() => import("./pages/app/Outputs"));
const Account = lazy(() => import("./pages/app/Account"));
const SafePage = lazy(() => import("./pages/app/Safe"));
const Rent = lazy(() => import("./pages/app/Rent"));
const Characters = lazy(() => import("./pages/app/Characters"));
const NotFound = lazy(() => import("./pages/NotFound"));

export default function App() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="models" element={<Models />} />
          <Route path="gpus" element={<Gpus />} />
          <Route path="gallery" element={<Gallery />} />
          <Route path="developers" element={<Developers />} />
          <Route path="token" element={<Token />} />
          <Route path="pricing" element={<Pricing />} />
          <Route path="ledger" element={<Ledger />} />
          <Route path="roadmap" element={<Roadmap />} />
          <Route path="contracts" element={<Contracts />} />
          <Route path="docs" element={<Docs />} />
          <Route path="terms" element={<Terms />} />
          <Route path="privacy" element={<Privacy />} />
          <Route path="app" element={<WalletRoot />}>
            <Route index element={<Forge />} />
            <Route path="outputs" element={<Outputs />} />
            <Route path="gpus" element={<Rent />} />
            <Route path="characters" element={<Characters />} />
            <Route path="account" element={<Account />} />
            <Route path="safe" element={<SafePage />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
