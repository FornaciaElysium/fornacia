import { PageHero } from "../components/PageHero";
import { Button, Section } from "../components/ui";
import { RoadList } from "../components/blocks";

export default function Roadmap() {
  return (
    <>
      <PageHero
        title={
          <>
            The road, one <em>milestone</em> at a time.
          </>
        }
        lead='Roman roads were marked every mile with a stone. Ours are marked by what you can use today. A milestone becomes "live" only when it is live.'
      >
        <div className="flex flex-wrap gap-3">
          <Button to="/app" arrow>
            Use what is live
          </Button>
          <Button to="/ledger" kind="secondary">
            Check the ledger
          </Button>
        </div>
      </PageHero>
      <Section>
        <div className="wrap max-w-[960px]">
          <RoadList />
        </div>
      </Section>
    </>
  );
}
