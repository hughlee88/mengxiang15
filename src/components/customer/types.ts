import type { getPublicListing, listPublicListings } from "@/server/listings/service";

export type PublicCard = NonNullable<Awaited<ReturnType<typeof listPublicListings>>["items"][number]>;
export type PublicListing = Awaited<ReturnType<typeof getPublicListing>>;
export type PublicMedia = PublicListing["media"][number];
