export type Project = {
  slug: string;
  name: string;
  /** Optional lowercase tail rendered in sans, e.g. SOUNDthis */
  nameTail?: string;
  kind: string;
  /** Honest labelling — concept work is labelled as concept work. */
  tags: string[];
  /** Tailwind-free class name defined in globals.css. Swap for a real image later. */
  artClass: string;
  /** Set once you have a real screenshot at /images/projects/<file>. */
  image?: string;
  summary: string;
};

export const projects: Project[] = [
  {
    slug: "luxe",
    name: "LUXE",
    kind: "Travel platform · AI",
    tags: ["Live site", "Next.js", "AI"],
    artClass: "art-luxe",
    image: "/images/projects/luxe.webp",
    summary:
      "A booking experience for places worth the flight. Built around imagery first, search second.",
  },
  {
    slug: "nexus",
    name: "NEXUS",
    kind: "Data intelligence",
    tags: ["Live demo", "Statistics engine", "AI"],
    artClass: "art-nexus",
    summary:
      "A dashboard that reads like an instrument panel instead of a spreadsheet.",
  },
  {
    slug: "nertia",
    name: "NERTIA",
    kind: "Running brand · AR",
    tags: ["Own venture", "In development", "AR prototype"],
    artClass: "art-nertia",
    summary:
      "Numbered running wear. A chip in every hem holds a sealed AR effect, and every run can be a race.",
  },
  {
    slug: "aide",
    name: "AIDE",
    kind: "AI front desk · Shops, clinics, HR",
    tags: ["Live demo", "Agentic AI", "Healthcare"],
    artClass: "art-aide",
    summary:
      "A front desk that texts back. It books the chair, checks in the patient, drafts the chart note, logs the sick call and gets a person on every emergency. The owner sees every move.",
  },
];

export function getProject(slug: string): Project | undefined {
  return projects.find((p) => p.slug === slug);
}
