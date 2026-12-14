// Photos as evidence for repairs: when they are expected, how they are stored, and what management is told when there
// are none. Pure, except uploadTicketPhotos, which takes the Supabase client.
export const MAX_PHOTOS = 12;
export const PHOTO_HELP = "Take one photo of the whole area and one close-up, before anything is cleaned up or repaired.";

// A report is never held up in an emergency. Otherwise a photo is expected, or the tenant says why there is none.
export function photosExpected({ priority, severity }) {
  return priority !== "urgent" && severity?.level !== "emergency";
}

// What management sees on a ticket without photos; "" when it has some.
export function missingPhotosNote(ticket) {
  if (ticket?.photos?.length) return "";
  const why = String(ticket?.availability?.no_photo_reason || "").trim();
  return why ? `No photos. The tenant’s reason: “${why}”` : "No photos. Ask the tenant for some before deciding what caused this.";
}

// Uploads images into the ticket's folder. Each gets its own name, so none overwrites another. → { paths, failed }
export async function uploadTicketPhotos(client, ticketId, files) {
  const paths = []; let failed = 0;
  for (const [i, file] of files.entries()) {
    const ext = (String(file.name).split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
    const path = `${ticketId}/${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    try {
      const { error } = await client.storage.from("maintenance-photos").upload(path, file, { contentType: file.type });
      if (error) failed++; else paths.push(path);
    } catch { failed++; }
  }
  return { paths, failed };
}
