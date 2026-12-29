// Developer profile imported from https://rajatmalik.dev (public profile and
// https://rajatmalik.dev/llms.txt). Kept in one data module so About, Help
// and diagnostics surfaces all show the same accurate contact details.

import type { MessageKey } from "@/i18n";

export interface DeveloperLink {
  id: "portfolio" | "email" | "github" | "linkedin" | "x" | "medium" | "substack" | "resume";
  label: string;
  url: string;
  descriptionKey: MessageKey;
}

export const DEVELOPER_PROFILE = {
  name: "Rajat Malik",
  role: "Senior Lead Software Engineer at Siemens",
  headline: "Frontend Architect & Engineering Lead",
  location: "Gurgaon, Haryana, India",
  availability: "Open to senior and lead frontend roles",
  summary:
    "Frontend architect and lead engineer with 15+ years building large-scale web products for enterprise, energy, telecom and fintech teams — the last 6+ years at Siemens after Siemens Energy and HCL. I set technical direction across architecture, performance, accessibility, testing and release quality, and stay hands-on in the code that delivers it.",
  highlights: [
    "15+ years shipping digital products",
    "6+ years at Siemens",
    "30+ open-source libraries & tools",
    "150+ technical articles",
    "47% performance improvement on energy automation platforms",
  ],
  coreStack: [
    "Angular",
    "React",
    "TypeScript",
    "Micro-frontends",
    "Design systems",
    "Web performance",
    "Accessibility (WCAG 2.2)",
    "Node.js",
  ],
  links: [
    {
      id: "portfolio",
      label: "rajatmalik.dev",
      url: "https://rajatmalik.dev",
      descriptionKey: "settings.about.developer.linkPortfolio",
    },
    {
      id: "email",
      label: "contact@rajatmalik.dev",
      url: "mailto:contact@rajatmalik.dev",
      descriptionKey: "settings.about.developer.linkEmail",
    },
    {
      id: "github",
      label: "github.com/malikrajat",
      url: "https://github.com/malikrajat",
      descriptionKey: "settings.about.developer.linkGitHub",
    },
    {
      id: "linkedin",
      label: "linkedin.com/in/errajatmalik",
      url: "https://www.linkedin.com/in/errajatmalik/",
      descriptionKey: "settings.about.developer.linkLinkedIn",
    },
    {
      id: "x",
      label: "@er_rajatmalik",
      url: "https://twitter.com/er_rajatmalik",
      descriptionKey: "settings.about.developer.linkX",
    },
    {
      id: "medium",
      label: "medium.com/@codewithrajat",
      url: "https://medium.com/@codewithrajat",
      descriptionKey: "settings.about.developer.linkMedium",
    },
    {
      id: "substack",
      label: "codewithrajat.substack.com",
      url: "https://codewithrajat.substack.com/",
      descriptionKey: "settings.about.developer.linkSubstack",
    },
    {
      id: "resume",
      label: "Résumé PDF",
      url: "https://rajatmalik.dev/assets/Rajat-JS-React-Angular.pdf",
      descriptionKey: "settings.about.developer.linkResume",
    },
  ] satisfies DeveloperLink[],
} as const;
