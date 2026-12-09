import { Seal } from "../components/Seal";
import { Button } from "../components/ui";

export default function NotFound() {
  return (
    <section className="wrap flex min-h-[80dvh] flex-col items-center justify-center gap-8 pt-16 text-center">
      <Seal size={140} glow={false} />
      <span className="label">Error CDIV</span>
      <h1 className="display text-[48px] text-marble sm:text-[64px]">
        This road leads <em>nowhere</em>.
      </h1>
      <p className="max-w-[44ch] text-[17px] text-marble-2">The page you asked for was never built, or it has moved. The forge is still lit.</p>
      <div className="flex flex-wrap justify-center gap-3">
        <Button to="/" arrow>
          Back to the forum
        </Button>
        <Button to="/app" kind="secondary">
          Open the Forge
        </Button>
      </div>
    </section>
  );
}
