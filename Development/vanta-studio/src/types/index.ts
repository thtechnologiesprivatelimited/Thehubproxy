export interface Service {
  id: string;
  icon: string;
  title: string;
  description: string;
  capabilities: string[];
}

export interface CaseStudy {
  id: string;
  title: string;
  category: string;
  description: string;
  image: string;
  tags: string[];
  color: string;
  metrics: { label: string; value: string }[];
  gridSize?: "standard" | "wide" | "tall";
  featured?: boolean;
  year?: string;
  challenge?: string;
  metricIcon?: string;
  filterCategory?: string;
  /** One-line statement of what I did on this project (solo positioning). */
  role?: string;
  /** Public link that proves it's real: App Store, Play Store, or live URL. Leave "" to hide the button. */
  liveUrl?: string;
  /** Button text for the live link, e.g. "App Store", "Play Store", "Live site". */
  liveLabel?: string;
}

export interface CaseStudyDetail {
  slug: string;
  title: string;
  subtitle: string;
  category: string;
  year: string;
  duration: string;
  role: string;
  client: string;
  color: string;
  heroImage: string;
  challenge: string;
  approach: string[];
  features: { title: string; description: string }[];
  gallery: string[];
  techStack: string[];
  results: { value: string; label: string }[];
  testimonial?: { quote: string; author: string; role: string };
  nextProject?: string;
  /** Public link that proves it's real: App Store, Play Store, or live URL. Leave "" to hide the button. */
  liveUrl?: string;
  /** Button text for the live link, e.g. "App Store", "Play Store", "Live site". */
  liveLabel?: string;
}

export interface Collaborator {
  id: string;
  name: string;
  role: string;
  company: string;
  category: "design" | "engineering" | "strategy" | "brand";
  avatar: string;
  location: string;
  website: string;
  description: string;
  specialties: string[];
}

export interface Testimonial {
  id: string;
  quote: string;
  author: string;
  title: string;
  company: string;
  avatar: string;
}

export interface ProcessStep {
  number: string;
  title: string;
  description: string;
  items: string[];
  itemsLabel: string;
  color: string;
}
