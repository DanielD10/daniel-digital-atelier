import type { Metadata } from "next";
import Link from "next/link";
import Masthead from "@/components/Masthead";
import AideStage from "@/components/aide/AideStage";
import ChartDesk from "@/components/aide/ChartDesk";
import { getProject } from "@/lib/projects";
import "./aide.css";

/**
 * AIDE.
 *
 * Like NEXUS, the case study and the working thing are one page: the
 * argument above, the demo straight under it. The stage reads the
 * clock in the browser, so the page itself is static.
 */

const project = getProject("aide")!;

export const metadata: Metadata = {
  title: "AIDE",
  description:
    "An AI front desk for small businesses, medical practices and HR. It books, takes orders, verifies patients, routes refills, drafts chart notes, logs time off, answers from the handbook and gets a person on every emergency, and the owner sees every action it takes.",
  alternates: { canonical: "/work/aide" },
  openGraph: {
    title: `AIDE — ${project.kind}`,
    description: project.summary,
    url: "/work/aide",
  },
};

export default function AidePage() {
  return (
    <div className="aide">
      <Masthead />
      <main id="main">
        <section className="aide-hero">
          <Link className="back" href="/work">
            ← All work
          </Link>
          <p className="aide-eyebrow">04 — AI front desk</p>
          <h1 className="aide-title">AIDE</h1>
          <p className="aide-standfirst">
            Small shops lose customers at the front desk. A text comes in mid-haircut, an order lands while the
            line&apos;s ten deep, a leak gets reported at 9 at night, a patient needs a refill while the phones are
            ringing, a forklift driver calls out sick at 5 AM. <strong>AIDE answers, books, rings up, checks in and
            escalates on its own</strong>, and every move it makes shows up on the owner&apos;s screen as it happens.
          </p>
          <p className="aide-label">
            The businesses below are made up, and so are their patients, their employees and their 555 numbers.
            Nothing on this page sends a real text or touches a real chart.
          </p>
        </section>

        <section className="aide-thesis">
          <div className="aide-thesis-item">
            <h3>Doing, not chatting</h3>
            <p>
              Most AI on small-business sites answers questions. That isn&apos;t the job. A front desk books the
              chair, takes the order and gets the owner on the phone when it matters. AIDE does those things through
              tools, the way a person uses the shop&apos;s calendar. When someone cancels, it fills the time from the
              waitlist and texts them, without being asked.
            </p>
          </div>
          <div className="aide-thesis-item">
            <h3>The tools hold the rules</h3>
            <p>
              The model never writes to the book. It asks a tool, and the tool checks the hours, the gaps, the lead
              time, the menu and the tax. Ask for something the shop wouldn&apos;t allow and the tool says no, and the
              model has to work with that.
            </p>
          </div>
          <div className="aide-thesis-item">
            <h3>The owner sees all of it</h3>
            <p>
              The board is the owner&apos;s screen. Everything AIDE books, orders or flags lands there tagged, and the
              log lists every action in order, refusals included. Mornings open on a summary of the night, built from
              what&apos;s on the board. Nobody has to trust a chatbot. They can check it.
            </p>
          </div>
          <div className="aide-thesis-item">
            <h3>Safety isn&apos;t a prompt</h3>
            <p>
              At the clinic and on the HR line, nothing about a person moves until their identity checks out, and that
              check lives in the tools. If a text sounds like an emergency and the reply forgot to say 911, code adds
              the line and pages a person. The model can be talked around. The code can&apos;t.
            </p>
          </div>
          <div className="aide-thesis-item">
            <h3>Cheap enough to leave on</h3>
            <p>
              It runs on Claude Haiku at low effort, and the part of the prompt that never changes is cached. By the
              token math, a thousand texts comes to about a dollar. Each visitor gets a daily allowance, and the key
              has a hard monthly limit.
            </p>
          </div>
        </section>

        <AideStage />

        <ChartDesk />

        <section className="aide-notes" aria-label="How it's built">
          <div className="aide-notes-grid">
            <section>
              <p className="micro">How it works</p>
              <h2>A loop and twenty-one tools.</h2>
              <p>
                Each text goes to Claude with the thread, the shop&apos;s facts and today&apos;s book. Claude either
                answers or asks for a tool. The tool runs on the server, its result goes back, and the loop repeats
                until there&apos;s something to text the customer, five steps at most. <b>The model decides what to
                do. Plain TypeScript decides what&apos;s allowed.</b>
              </p>
              <p>
                The chart note is one call that has to come back as JSON in the note&apos;s shape. Then code checks
                it: a source for every line, every number said out loud, nothing she&apos;s allergic to, a code the
                exam supports.
              </p>
            </section>
            <section>
              <p className="micro">How it stays honest</p>
              <h2>It can&apos;t make things up.</h2>
              <p>
                It only offers times a tool returned and only quotes prices from the shop&apos;s list. It confirms
                before it books, texts a confirmation after, and hands complaints, discounts and emergencies to the
                owner instead of improvising. The scenes are scripted texts, but every booking in them runs through
                the same tools against the same book. When the live model&apos;s on, the phone is yours. Try to break
                it.
              </p>
            </section>
            <section>
              <p className="micro">What&apos;s next</p>
              <h2>A real number and a real calendar.</h2>
              <p>
                The tools are the seam. Swap the in-memory book for Google Calendar, Square or Acuity, or a
                practice&apos;s EHR over FHIR, point a Twilio number at the same loop, and the agent doesn&apos;t
                change. Here the book lives in your browser and resets when you leave. Nothing about a visitor is
                stored.
              </p>
              <p>
                A real practice needs more than code: a business associate agreement with every vendor that touches
                patient information, from the model to the texting service to the host, and the number a patient
                texts from as a second check on who they are.
              </p>
              <p>
                Want one on your shop&apos;s number? <Link href="/contact">Get in touch</Link>.
              </p>
            </section>
            <p className="aide-stack">
              Next.js 16 · React 19 · TypeScript · Claude Haiku 5.5 · Tool use · Structured outputs · Prompt caching ·
              Vercel
            </p>
          </div>
        </section>

        <div className="aide-more">
          <Link href="/work" className="nxx">
            <span className="micro">More work</span>
            <span className="nxx-title">
              All projects <span aria-hidden="true">&#8594;</span>
            </span>
            <span className="nxx-line">LUXE, NEXUS and NERTIA.</span>
          </Link>
        </div>
      </main>
    </div>
  );
}
