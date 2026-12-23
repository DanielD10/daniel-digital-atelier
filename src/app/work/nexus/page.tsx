import type { Metadata } from "next";
import Link from "next/link";
import Masthead from "@/components/Masthead";
import Grid from "@/components/nexus/Grid";
import NexusConsole from "@/components/nexus/NexusConsole";
import { getProject } from "@/lib/projects";
import { resolveDemo } from "@/lib/nexus/resolve";
import { getAccess, peekSession } from "@/lib/nexus/store";
import "./nexus.css";

/**
 * NEXUS.
 *
 * The case study and the working thing are the same page. A dashboard
 * that claims to be different is worth nothing as a screenshot, so the
 * argument is made above and then demonstrated immediately below it,
 * on a sample dataset the reader can replace with their own.
 *
 * The demo is analysed here, on the server, at render time — the first
 * paint is a populated instrument rather than a spinner.
 */

const project = getProject("nexus")!;

export const metadata: Metadata = {
  title: "NEXUS",
  description:
    "A data analysis panel that finds what matters in your data without waiting to be asked, and shows the exact rows behind every finding.",
  alternates: { canonical: "/work/nexus" },
  openGraph: {
    title: `NEXUS — ${project.kind}`,
    description: project.summary,
    url: "/work/nexus",
  },
};

/*
 * Rendered per request, because the gate's state is per visitor:
 * baking the unlocked panel into a cached page would show the wrong
 * thing to everyone after the first person. Reading the session cookie
 * below is what opts this route in — an explicit `force-dynamic` on top
 * of that conflicts with prerendering and 500s every request. The demo
 * analysis is cached in module scope, so the per-request cost is the
 * cookie read and nothing else.
 */
export default async function NexusPage() {
  const demo = resolveDemo();
  const session = await peekSession();
  const access = session ? await getAccess(session) : null;

  return (
    <div className="nex">
      <Masthead />
      <main id="main">
        <section className="nex-hero">
          <div className="nex-hero-inner">
            <Link className="back" href="/work">← All work</Link>
            <p className="nex-eyebrow">02 — Data intelligence</p>
            <div className="nex-hero-row">
              <h1 className="nex-title">NEXUS</h1>
              <p className="nex-standfirst">
                Most analytics tools wait for you to ask the right question. <strong>NEXUS
                asks them all first</strong>, ranks what it finds by how much it matters,
                and shows you the exact rows behind every finding.
              </p>
            </div>
          </div>
          <Grid />
        </section>

        <section className="nex-thesis">
          <div className="nex-thesis-item">
            <h3>Why most tools stay quiet</h3>
            <p>
              A dashboard that draws its own conclusions can get one wrong, and one
              wrong call can cost a vendor the client. A chart that only displays
              numbers can&apos;t be wrong, so most tools stop there. Newer AI features let
              you type a question instead of building a report, but they still only
              help if you already know what to ask.
            </p>
          </div>
          <div className="nex-thesis-item">
            <h3>Show the evidence</h3>
            <p>
              The answer to &ldquo;what if it&apos;s wrong?&rdquo; isn&apos;t to say less. It&apos;s to
              show the evidence. Every finding links to the exact rows that produced
              it, one click away. When anyone can check the result, a clear conclusion
              stops being a risk.
            </p>
          </div>
          <div className="nex-thesis-item">
            <h3>Proven math, plain English</h3>
            <p>
              Established statistical tests do the finding: they catch a number that
              jumps and stays changed, two measures that move together, a group that
              differs from the rest, and values far outside the norm. The same file
              always gives the same results. Where AI is used, it only puts results
              into words or turns a typed question into a query. It never sees your
              rows and never produces a number.
            </p>
          </div>
          <div className="nex-thesis-item">
            <h3>Most important first</h3>
            <p>
              Findings are ranked by how much they should matter to you: how big the
              effect is, how much of your data it covers, and how certain the test is.
              A dramatic swing across twenty rows ranks below a moderate one across
              half your data. Weak or noisy results are left out, not listed to fill
              space.
            </p>
          </div>
        </section>

        <NexusConsole
          initial={{
            id: demo.id,
            name: demo.name,
            analysis: demo.analysis,
            stored: false,
          }}
          tier={access?.tier ?? "anonymous"}
        />
      </main>
    </div>
  );
}
