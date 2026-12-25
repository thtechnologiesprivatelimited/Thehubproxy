import Link from "next/link";
import { Navbar } from "@/components/layout/Navbar";
import { Container } from "@/components/ui/Container";
import { Button } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <>
      <Navbar />
      <main className="min-h-screen flex items-center">
        <Container className="text-center">
          <p className="text-8xl md:text-9xl font-[family-name:var(--font-sansita)] text-vanta-100">
            404
          </p>
          <h1 className="mt-4 text-3xl md:text-4xl font-[family-name:var(--font-sansita)] text-vanta-950">
            Page not found
          </h1>
          <p className="mt-4 text-lg text-vanta-500 max-w-md mx-auto font-[family-name:var(--font-inter)]">
            The page you&apos;re looking for doesn&apos;t exist or has been moved.
          </p>
          <div className="mt-8">
            <Button href="/">Back to Home</Button>
          </div>
        </Container>
      </main>
    </>
  );
}
