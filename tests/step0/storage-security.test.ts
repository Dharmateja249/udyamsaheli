import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.TEST_SUPABASE_URL;
const supabaseAnonKey = process.env.TEST_SUPABASE_ANON_KEY;
const bucket = process.env.TEST_SUPABASE_STORAGE_BUCKET || "udyamsaheli-media";
const describeSupabase = supabaseUrl && supabaseAnonKey ? describe : describe.skip;

describeSupabase("Step 0 Supabase Storage Security", () => {
  it("blocks anonymous (anon key) uploads to udyamsaheli-media", async () => {
    const anonClient = createClient(supabaseUrl!, supabaseAnonKey!);
    const dummyBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

    // A DNS error or an absent bucket cannot establish write protection.
    const { error } = await anonClient.storage
      .from(bucket)
      .upload(`test-anon-${Date.now()}.jpg`, dummyBytes, {
        contentType: "image/jpeg",
      });

    expect(error?.message).toMatch(/row.level security|unauthorized|permission denied|forbidden/i);
    const listing = await anonClient.storage.from(bucket).list("", { limit: 1 });
    if (listing.error) {
      expect(listing.error.message).toMatch(/row.level security|unauthorized|permission denied|forbidden/i);
    } else {
      expect(listing.data).toEqual([]);
    }
  });
});
