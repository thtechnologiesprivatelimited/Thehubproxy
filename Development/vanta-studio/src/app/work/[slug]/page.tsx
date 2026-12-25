import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { caseStudyDetails } from "@/lib/data";
import WorkDetailClient from "./WorkDetailClient";

interface PageProps {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  return caseStudyDetails.map((study) => ({ slug: study.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const project = caseStudyDetails.find((p) => p.slug === slug);

  if (!project) {
    return { title: "Project Not Found — Vanta Studio" };
  }

  return {
    title: project.title,
    description: project.subtitle,
    openGraph: {
      title: project.title,
      description: project.subtitle,
      type: "article",
    },
  };
}

export default async function WorkDetailPage({ params }: PageProps) {
  const { slug } = await params;
  const project = caseStudyDetails.find((p) => p.slug === slug);

  if (!project) {
    notFound();
  }

  return <WorkDetailClient slug={slug} />;
}
