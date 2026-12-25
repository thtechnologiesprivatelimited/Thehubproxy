import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f9fafb]">
      <div className="max-w-md text-center">
        <h1 className="text-6xl font-bold text-[#4f46e5]">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-[#111827]">Page not found</h2>
        <p className="mt-2 text-sm text-[#6b7280]">
          The page you&apos;re looking for doesn&apos;t exist or has been moved.
        </p>
        <Link
          href="/dashboard"
          className="mt-6 inline-block rounded-lg bg-[#4f46e5] px-4 py-2 text-sm font-medium text-white hover:bg-[#4338ca]"
        >
          Go to Dashboard
        </Link>
      </div>
    </div>
  );
}
