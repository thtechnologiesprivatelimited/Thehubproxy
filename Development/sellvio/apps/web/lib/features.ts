import { useState, useEffect } from "react";

type Feature = {
  key: string;
  name: string;
  category: string;
  enabled: boolean;
  limit?: number | null;
};

let cachedFeatures: Feature[] | null = null;

export function useFeatures() {
  const [features, setFeatures] = useState<Feature[]>(cachedFeatures || []);
  const [loading, setLoading] = useState(!cachedFeatures);

  useEffect(() => {
    if (cachedFeatures) return;
    const params = new URLSearchParams();
    params.set("input", JSON.stringify({}));
    fetch(`/api/trpc/features.myFeatures?${params}`, {
      credentials: "include",
    })
      .then((r) => r.json())
      .then((d) => {
        const data = d.result?.data?.json;
        if (data) {
          cachedFeatures = data;
          setFeatures(data);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const hasFeature = (key: string): boolean => {
    return features.find((f) => f.key === key)?.enabled ?? true; // Default true if not loaded
  };

  const getFeatureLimit = (key: string): number | null | undefined => {
    return features.find((f) => f.key === key)?.limit;
  };

  return { features, loading, hasFeature, getFeatureLimit };
}

export function clearFeatureCache() {
  cachedFeatures = null;
}
