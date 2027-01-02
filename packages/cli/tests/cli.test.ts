import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { SoniloClient } from "sonilo";
import {
  DUBBING_WAIT_TIMEOUT_MS,
  MUSIC_SEGMENTS,
  STEMS_WAIT_TIMEOUT_MS,
  SFX_SEGMENTS,
  buildClient,
  extFromUrl,
  extractApiKey,
  formatTrialSummary,
  languageOutputPath,
  outputPath,
  parseDubbingArgs,
  parseFormat,
  parseProofreadArgs,
  parseSubtitles,
  readSegments,
  runAccount,
  runAuthCommand,
  runDubbing,
  runProofread,
  runTasksGet,
  runTasksWait,
  runTextToMusic,
  runUsage,
  runVideoToMusic,
  runVideoToSfx,
  runVideoToSound,
  runVideoToVideoMusic,
  runVideoToVideoSfx,
  runVideoToVideoSound,
  stemOutputPath,
  subtitleExportLines,
  subtitleOutputPath,
  subtitlePreflightLines,
  proofreadWarningLines,
  variantOutputPath,
} from "../src/cli.js";
import { writeCredential, type StoredCredential } from "../src/credentials.js";
import { json, mockClient } from "./helpers.js";

/** A one-shot readable stream carrying `content`, for `--segments @-`. */
function stdinWith(content: string): NodeJS.ReadableStream {
  return Readable.from([content]);
}

// Only writeFile is mocked (tests assert what would have been written without
// touching disk); readFile passes through to the real implementation so
// `--segments @<path>` tests can read real temp files.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    writeFile: vi.fn().mockResolvedValue(undefined),
  };
});

describe("outputPath", () => {
  it("uses the explicit path when given", () => {
    expect(outputPath("track.wav", "m4a")).toBe("track.wav");
  });

  it("falls back to output.<ext> when omitted", () => {
    expect(outputPath(undefined, "m4a")).toBe("output.m4a");
    expect(outputPath(undefined, "wav")).toBe("output.wav");
  });
});

describe("parseFormat", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("folds case so --format WAV behaves like wav", () => {
    expect(parseFormat("WAV", ["m4a", "wav"] as const, "m4a")).toBe("wav");
  });

  it("falls back when the value is undefined", () => {
    expect(parseFormat(undefined, ["m4a", "wav"] as const, "m4a")).toBe("m4a");
  });

  it("exits on an unsupported format instead of mislabeling the file", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    expect(() => parseFormat("flac", ["m4a", "wav"] as const, "m4a")).toThrow("process.exit");
  });
});

describe("extractApiKey", () => {
  it("strips --api-key when it comes after the command", () => {
    expect(extractApiKey(["account", "--api-key", "sk-1"])).toEqual({
      apiKeyFlag: "sk-1",
      rest: ["account"],
    });
  });

  it("strips --api-key when it comes before the command", () => {
    expect(extractApiKey(["--api-key", "sk-1", "account"])).toEqual({
      apiKeyFlag: "sk-1",
      rest: ["account"],
    });
  });

  it("returns the args unchanged when --api-key is absent", () => {
    expect(extractApiKey(["account"])).toEqual({ apiKeyFlag: undefined, rest: ["account"] });
  });
});

describe("extFromUrl", () => {
  it("reads the extension from the path, ignoring the query string", () => {
    expect(extFromUrl("https://cdn.example.com/a/out.mp4?sig=abc", "bin")).toBe("mp4");
  });

  it("falls back when the path has no extension", () => {
    expect(extFromUrl("https://cdn.example.com/a/out", "mp4")).toBe("mp4");
  });
});

describe("stemOutputPath", () => {
  it("inserts the stem before the extension, taken from the stem's own URL", () => {
    expect(stemOutputPath("mix.wav", "music", "https://cdn.example.com/a/mix.music.wav")).toBe(
      "mix.music.wav",
    );
  });

  it("uses the stem's own extension even when it differs from the main output", () => {
    // Matches the Python CLI reference: a .wav combined output can still have
    // an .m4a music stem, because each stem is its own re-hosted artifact.
    expect(stemOutputPath("mix.wav", "music", "https://cdn.example.com/a/mix.music.m4a")).toBe(
      "mix.music.m4a",
    );
  });

  it("falls back to the main output's extension when the stem URL has none", () => {
    expect(stemOutputPath("mix.wav", "sfx", "https://cdn.example.com/a/mix-sfx")).toBe(
      "mix.sfx.wav",
    );
  });

  it("preserves a directory component without mistaking a dot in it for an extension", () => {
    expect(
      stemOutputPath("out/v1.2/mix.wav", "music", "https://cdn.example.com/a/x.m4a"),
    ).toBe("out/v1.2/mix.music.m4a");
  });
});

describe("readSegments", () => {
  let tmpDir: string;

  afterEach(() => {
    vi.restoreAllMocks();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns undefined when the flag was not passed", async () => {
    await expect(readSegments("text-to-music", undefined, MUSIC_SEGMENTS)).resolves.toBeUndefined();
  });

  it("parses an inline JSON array", async () => {
    await expect(
      readSegments(
        "text-to-music",
        '[{"start":0,"prompt":"airy pads","label":"intro"}]',
        MUSIC_SEGMENTS,
      ),
    ).resolves.toEqual([{ start: 0, prompt: "airy pads", label: "intro" }]);
  });

  it("reads from @<path>", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "sonilo-segments-"));
    const file = join(tmpDir, "segments.json");
    writeFileSync(file, '[{"start":0,"end":5,"prompt":"engine hum"}]');

    await expect(readSegments("video-to-sfx", `@${file}`, SFX_SEGMENTS)).resolves.toEqual([
      { start: 0, end: 5, prompt: "engine hum" },
    ]);
  });

  it("reads from @- (stdin)", async () => {
    const stdin = stdinWith('[{"start":0,"prompt":"airy pads"}]');
    await expect(readSegments("text-to-music", "@-", MUSIC_SEGMENTS, stdin)).resolves.toEqual([
      { start: 0, prompt: "airy pads" },
    ]);
  });

  it("fails with the parse error and names the inline value as the source", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(readSegments("text-to-music", "{not json", MUSIC_SEGMENTS)).rejects.toThrow(
      "process.exit",
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("text-to-music --segments: invalid JSON in the --segments value"),
    );
  });

  it("fails with the parse error and names the file as the source", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "sonilo-segments-"));
    const file = join(tmpDir, "bad.json");
    writeFileSync(file, "{not json");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(readSegments("text-to-music", `@${file}`, MUSIC_SEGMENTS)).rejects.toThrow(
      "process.exit",
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(`text-to-music --segments: invalid JSON in file "${file}"`),
    );
  });

  it("fails when the value is not an array", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      readSegments("text-to-music", '{"start":0,"prompt":"x"}', MUSIC_SEGMENTS),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("text-to-music --segments must be a non-empty JSON array"),
    );
  });

  it("fails when the array is empty", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(readSegments("text-to-music", "[]", MUSIC_SEGMENTS)).rejects.toThrow(
      "process.exit",
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("got an empty array"),
    );
  });

  it("rejects a music command given SFX-shaped segments, naming the music shape", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      readSegments(
        "video-to-music",
        '[{"start":0,"end":5,"prompt":"engine hum"}]',
        MUSIC_SEGMENTS,
      ),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      "sonilo: video-to-music segments take {start, prompt, label?} — got an object with keys start, end, prompt",
    );
  });

  it("rejects an SFX command given music-shaped segments, naming the SFX shape", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      readSegments(
        "video-to-sfx",
        '[{"start":0,"prompt":"airy pads","label":"intro"}]',
        SFX_SEGMENTS,
      ),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      "sonilo: video-to-sfx segments take {start, end, prompt} — got an object with keys start, prompt, label",
    );
  });

  it("fails when a required field has the wrong type", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      readSegments("text-to-music", '[{"start":"0","prompt":"x"}]', MUSIC_SEGMENTS),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('"start" must be a number'),
    );
  });

  it("passes an unrecognized future key through untouched", async () => {
    await expect(
      readSegments(
        "text-to-music",
        '[{"start":0,"prompt":"x","futureField":"kept"}]',
        MUSIC_SEGMENTS,
      ),
    ).resolves.toEqual([{ start: 0, prompt: "x", futureField: "kept" }]);
  });
});

describe("runTextToMusic --segments", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reaches the async submit request as JSON", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/text-to-music")
        ? json({ task_id: "tm1", status: "processing" })
        : json({
            task_id: "tm1",
            status: "succeeded",
            audio: [{ stream_index: 0, url: "https://cdn.example.com/out.m4a" }],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runTextToMusic(client, [
      "--prompt",
      "warm pads",
      "--duration",
      "30",
      "--async",
      "--segments",
      '[{"start":0,"prompt":"airy pads","label":"intro"}]',
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("segments")).toBe(
      JSON.stringify([{ start: 0, prompt: "airy pads", label: "intro" }]),
    );
  });

  it("sends no segments field at all when --segments is omitted", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/text-to-music")
        ? json({ task_id: "tm2", status: "processing" })
        : json({
            task_id: "tm2",
            status: "succeeded",
            audio: [{ stream_index: 0, url: "https://cdn.example.com/out.m4a" }],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runTextToMusic(client, ["--prompt", "warm pads", "--duration", "30", "--async"]);

    const form = calls[0]!.init.body as FormData;
    expect(form.has("segments")).toBe(false);
  });

  it("forces --async and posts variants_num when --variants > 1", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/text-to-music")
        ? json({ task_id: "tm3", status: "processing" })
        : json({
            task_id: "tm3",
            status: "succeeded",
            audio: [{ stream_index: 0, url: "https://cdn.example.com/out.m4a" }],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    // No --async passed: --variants 3 alone must force it, same as --format wav.
    await runTextToMusic(client, [
      "--prompt",
      "warm pads",
      "--duration",
      "30",
      "--variants",
      "3",
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("mode")).toBe("async");
    expect(form.get("variants_num")).toBe("3");
  });

  it("writes one indexed file per variant when audio[] has more than one entry", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/text-to-music")
        ? json({ task_id: "tm4", status: "processing" })
        : json({
            task_id: "tm4",
            status: "succeeded",
            audio: [
              { stream_index: 0, url: "https://cdn.example.com/v0.wav" },
              { stream_index: 1, url: "https://cdn.example.com/v1.wav" },
            ],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runTextToMusic(client, [
      "--prompt",
      "warm pads",
      "--duration",
      "30",
      "--variants",
      "2",
      "--output",
      "track.wav",
    ]);

    const written = vi.mocked(writeFile).mock.calls.map((c) => c[0]);
    expect(written).toEqual(["track.0.wav", "track.1.wav"]);
  });

  it("writes a single unsuffixed file when audio[] has exactly one entry, even with --async", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/text-to-music")
        ? json({ task_id: "tm5", status: "processing" })
        : json({
            task_id: "tm5",
            status: "succeeded",
            audio: [{ stream_index: 0, url: "https://cdn.example.com/out.wav" }],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runTextToMusic(client, [
      "--prompt",
      "warm pads",
      "--duration",
      "30",
      "--async",
      "--output",
      "track.wav",
    ]);

    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual(["track.wav"]);
  });
});

/** One full stems entry for `stream_index`, each stem URL carrying its own
 * extension so the written filenames can be asserted end to end. */
function stemsEntry(streamIndex: number, ext = "wav") {
  const stem = (name: string) => ({
    url: `https://cdn.example.com/s${streamIndex}.${name}.${ext}`,
    content_type: "audio/wav",
    file_size: 1,
  });
  return {
    stream_index: streamIndex,
    drums: stem("drums"),
    bass: stem("bass"),
    vocals: stem("vocals"),
    other: stem("other"),
  };
}

describe("runTextToMusic --stems", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("forces --async, posts stems, waits with the longer stems timeout, and writes the four stem files", async () => {
    const { client, calls } = mockClient(() =>
      json({ task_id: "ts1", status: "processing" }),
    );
    const waitSpy = vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "ts1",
      status: "succeeded",
      audio: [{ stream_index: 0, url: "https://cdn.example.com/out.wav" }],
      stems: [stemsEntry(0)],
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    // No --async passed: --stems alone must force it, same as --format wav.
    await runTextToMusic(client, [
      "--prompt",
      "warm pads",
      "--duration",
      "30",
      "--stems",
      "--output",
      "track.wav",
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("mode")).toBe("async");
    expect(form.get("stems")).toBe("true");
    // Separation can add up to 30 minutes on top of generation, so the wait
    // must outlast the SDK's generic 10-minute default.
    expect(waitSpy).toHaveBeenCalledWith("ts1", { timeout: STEMS_WAIT_TIMEOUT_MS });
    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual([
      "track.wav",
      "track.drums.wav",
      "track.bass.wav",
      "track.vocals.wav",
      "track.other.wav",
    ]);
  });

  it("posts no stems field and no longer timeout without the flag", async () => {
    const { client, calls } = mockClient(() =>
      json({ task_id: "ts2", status: "processing" }),
    );
    const waitSpy = vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "ts2",
      status: "succeeded",
      audio: [{ stream_index: 0, url: "https://cdn.example.com/out.m4a" }],
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runTextToMusic(client, ["--prompt", "warm pads", "--duration", "30", "--async"]);

    expect((calls[0]!.init.body as FormData).has("stems")).toBe(false);
    expect(waitSpy).toHaveBeenCalledWith("ts2", {});
  });

  it("fails when stems were requested but none came back, naming the API's reason", async () => {
    const { client } = mockClient(() =>
      json({ task_id: "ts3", status: "processing" }),
    );
    vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "ts3",
      status: "succeeded",
      audio: [{ stream_index: 0, url: "https://cdn.example.com/out.wav" }],
      stems_error: "separation service unavailable",
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    vi.mocked(writeFile).mockClear();

    await expect(
      runTextToMusic(client, [
        "--prompt",
        "warm pads",
        "--duration",
        "30",
        "--stems",
        "--output",
        "track.wav",
      ]),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      "sonilo: text-to-music: no stems came back — separation service unavailable",
    );
    // The generated track itself is intact and already paid for, so it is on
    // disk before the exit code reports the missing stems.
    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual(["track.wav"]);
  });
});

describe("runVideoToMusic --segments", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reaches the async submit request as JSON", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-music")
        ? json({ task_id: "vm1", status: "processing" })
        : json({
            task_id: "vm1",
            status: "succeeded",
            audio: [{ stream_index: 0, url: "https://cdn.example.com/out.m4a" }],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--async",
      "--segments",
      '[{"start":0,"prompt":"tense synths"}]',
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("segments")).toBe(JSON.stringify([{ start: 0, prompt: "tense synths" }]));
  });

  it("forces --async and posts variants_num when --variants > 1, without --async passed", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-music")
        ? json({ task_id: "vm2", status: "processing" })
        : json({
            task_id: "vm2",
            status: "succeeded",
            audio: [
              { stream_index: 0, url: "https://cdn.example.com/v0.m4a" },
              { stream_index: 1, url: "https://cdn.example.com/v1.m4a" },
            ],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--variants",
      "2",
      "--output",
      "score.m4a",
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("mode")).toBe("async");
    expect(form.get("variants_num")).toBe("2");
    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual([
      "score.0.m4a",
      "score.1.m4a",
    ]);
  });
});

describe("runVideoToMusic --prompt-influence", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** An NDJSON stream Response, for the non-async path. */
  function ndjson(events: unknown[]): Response {
    return new Response(events.map((e) => JSON.stringify(e)).join("\n") + "\n", {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });
  }

  it("posts prompt_influence 0 on the plain stream — it never forces --async and 0 is not dropped", async () => {
    const { client, calls } = mockClient(() =>
      ndjson([{ type: "audio_chunk", data: btoa("x") }, { type: "complete" }]),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--prompt-influence",
      "0",
    ]);

    // Exactly one request, and it is the stream (no mode field): the flag did
    // not force the async path.
    expect(calls.length).toBe(1);
    const form = calls[0]!.init.body as FormData;
    expect(form.has("mode")).toBe(false);
    expect(form.get("prompt_influence")).toBe("0");
  });

  it("posts prompt_influence on the async submit and omits it when the flag is absent", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-music")
        ? json({ task_id: "vm3", status: "processing" })
        : json({
            task_id: "vm3",
            status: "succeeded",
            audio: [{ stream_index: 0, url: "https://cdn.example.com/out.m4a" }],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--async",
      "--prompt-influence",
      "0.8",
    ]);
    expect((calls[0]!.init.body as FormData).get("prompt_influence")).toBe("0.8");

    calls.length = 0;
    await runVideoToMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--async",
    ]);
    expect((calls[0]!.init.body as FormData).has("prompt_influence")).toBe(false);
  });
});

describe("runVideoToMusic --stems", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("forces --async, posts stems, and writes each variant's stem files matched by stream_index", async () => {
    const { client, calls } = mockClient(() =>
      json({ task_id: "vs1", status: "processing" }),
    );
    const waitSpy = vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "vs1",
      status: "succeeded",
      audio: [
        { stream_index: 0, url: "https://cdn.example.com/v0.m4a" },
        { stream_index: 1, url: "https://cdn.example.com/v1.m4a" },
      ],
      // Stream 0 did not separate: the stems array is shorter than audio and
      // its single entry belongs to stream 1 — matching by position would
      // pin these files on variant 0.
      stems: [stemsEntry(1, "m4a")],
      stems_error: "separation failed for stream 0",
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--variants",
      "2",
      "--stems",
      "--output",
      "score.m4a",
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("mode")).toBe("async");
    expect(form.get("stems")).toBe("true");
    expect(waitSpy).toHaveBeenCalledWith("vs1", { timeout: STEMS_WAIT_TIMEOUT_MS });
    // Variant 0's main track has no stem files; variant 1 carries all four.
    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual([
      "score.0.m4a",
      "score.1.m4a",
      "score.1.drums.m4a",
      "score.1.bass.m4a",
      "score.1.vocals.m4a",
      "score.1.other.m4a",
    ]);
    // stems_error alongside a partial stems array is a warning, not a
    // failure: the run still exits 0 with everything that arrived on disk.
    expect(errorSpy).toHaveBeenCalledWith(
      "video-to-music: warning: some stems are missing — separation failed for stream 0",
    );
  });

  it("omits stems from the submit without the flag", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-music")
        ? json({ task_id: "vs2", status: "processing" })
        : json({
            task_id: "vs2",
            status: "succeeded",
            audio: [{ stream_index: 0, url: "https://cdn.example.com/out.m4a" }],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--async",
    ]);

    expect((calls[0]!.init.body as FormData).has("stems")).toBe(false);
  });
});

describe("runVideoToSfx --segments", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reaches the submit request from inline JSON", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-sfx")
        ? json({ task_id: "vs1", status: "processing" })
        : json({
            task_id: "vs1",
            status: "succeeded",
            audio: { url: "https://cdn.example.com/foley.wav" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToSfx(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--segments",
      '[{"start":0,"end":5,"prompt":"engine hum"}]',
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("segments")).toBe(
      JSON.stringify([{ start: 0, end: 5, prompt: "engine hum" }]),
    );
  });

  it("reaches the submit request from @<file>", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "sonilo-segments-"));
    try {
      const file = join(tmpDir, "segments.json");
      writeFileSync(file, '[{"start":0,"end":5,"prompt":"engine hum"}]');
      const { client, calls } = mockClient((url) =>
        url.endsWith("/v1/video-to-sfx")
          ? json({ task_id: "vs2", status: "processing" })
          : json({
              task_id: "vs2",
              status: "succeeded",
              audio: { url: "https://cdn.example.com/foley.wav" },
            }),
      );
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(console, "log").mockImplementation(() => {});

      await runVideoToSfx(client, [
        "--video-url",
        "https://in.example.com/clip.mp4",
        "--segments",
        `@${file}`,
      ]);

      const form = calls[0]!.init.body as FormData;
      expect(form.get("segments")).toBe(
        JSON.stringify([{ start: 0, end: 5, prompt: "engine hum" }]),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exits with a shape-mismatch error naming video-to-sfx when given music-shaped segments", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runVideoToSfx(client, [
        "--video-url",
        "https://in.example.com/clip.mp4",
        "--segments",
        '[{"start":0,"prompt":"airy pads"}]',
      ]),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("video-to-sfx segments take {start, end, prompt}"),
    );
  });
});

describe("runVideoToSound", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("submits to /v1/video-to-sound, polls, and downloads output_url", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "t1", status: "processing" })
        : json({
            task_id: "t1",
            status: "succeeded",
            output_url: "https://cdn.example.com/out.m4a",
            output_type: "audio",
          }),
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToSound(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--sfx-prompt",
      "footsteps",
    ]);

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/video-to-sound");
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://cdn.example.com/out.m4a",
      expect.anything(),
    );
    expect(vi.mocked(writeFile)).toHaveBeenCalled();
  });

  it("exits when neither --video nor --video-url is given", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(runVideoToSound(client, ["--sfx-prompt", "x"])).rejects.toThrow("process.exit");
  });

  it("sends --segments through to the request", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "t1b", status: "processing" })
        : json({
            task_id: "t1b",
            status: "succeeded",
            output_url: "https://cdn.example.com/out.m4a",
            output_type: "audio",
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToSound(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--segments",
      '[{"start":0,"end":5,"prompt":"footsteps"}]',
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("segments")).toBe(JSON.stringify([{ start: 0, end: 5, prompt: "footsteps" }]));
  });

  /** A succeeded video-to-sound result carrying all three stems, for the
   * --stem tests below. `music_processed` is deliberately absent — it only
   * exists when preserveSpeech/ducking altered the music bed, which none of
   * these requests set. */
  function soundResultBody(taskId: string) {
    return json({
      task_id: taskId,
      status: "succeeded",
      output_url: "https://cdn.example.com/sound.wav",
      output_type: "audio",
      music: { url: "https://cdn.example.com/sound.music.m4a" },
      sfx: { url: "https://cdn.example.com/sound.sfx.wav" },
    });
  }

  it("writes exactly one file when --stem is omitted", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "st1", status: "processing" })
        : soundResultBody("st1"),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToSound(client, ["--video-url", "https://in.example.com/clip.mp4"]);

    expect(vi.mocked(writeFile).mock.calls).toHaveLength(1);
  });

  it("writes a requested --stem file alongside the combined output, extension taken from the stem's own URL", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "st2", status: "processing" })
        : soundResultBody("st2"),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToSound(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--output",
      "mix.wav",
      "--stem",
      "music",
    ]);

    const written = vi.mocked(writeFile).mock.calls.map((c) => c[0]);
    // "mix.wav" is the combined output; "mix.music.m4a" is the stem — .m4a
    // because that is the extension on the stem's own URL, not the
    // combined output's .wav.
    expect(written).toEqual(["mix.wav", "mix.music.m4a"]);
  });

  it("writes one file per repeated --stem flag", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "st3", status: "processing" })
        : soundResultBody("st3"),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToSound(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--output",
      "mix.wav",
      "--stem",
      "music",
      "--stem",
      "sfx",
    ]);

    const written = vi.mocked(writeFile).mock.calls.map((c) => c[0]);
    expect(written).toEqual(["mix.wav", "mix.music.m4a", "mix.sfx.wav"]);
  });

  it("rejects an unrecognized --stem value, naming the valid ones", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runVideoToSound(client, [
        "--video-url",
        "https://in.example.com/clip.mp4",
        "--stem",
        "vocals",
      ]),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      'sonilo: invalid --stem "vocals". Allowed: music, music_processed, sfx',
    );
  });

  it("fails clearly, not silently or with an empty file, when the requested stem is absent from the result", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "st4", status: "processing" })
        : soundResultBody("st4"), // no music_processed
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runVideoToSound(client, [
        "--video-url",
        "https://in.example.com/clip.mp4",
        "--stem",
        "music_processed",
      ]),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        'video-to-sound: no "music_processed" stem on this result (status: succeeded)',
      ),
    );
  });

  it("posts variants_num and writes one indexed output (plus stems) per variant", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "vst1", status: "processing" })
        : json({
            task_id: "vst1",
            status: "succeeded",
            output_url: "https://cdn.example.com/sound0.wav",
            output_type: "audio",
            music: { url: "https://cdn.example.com/music0.m4a" },
            sfx: { url: "https://cdn.example.com/sfx0.wav" },
            outputs: [
              {
                variant_index: 0,
                output_url: "https://cdn.example.com/sound0.wav",
                output_type: "audio",
                output_bytes: 1,
                music: { url: "https://cdn.example.com/music0.m4a" },
                sfx: { url: "https://cdn.example.com/sfx0.wav" },
              },
              {
                variant_index: 1,
                output_url: "https://cdn.example.com/sound1.wav",
                output_type: "audio",
                output_bytes: 1,
                music: { url: "https://cdn.example.com/music1.m4a" },
                sfx: { url: "https://cdn.example.com/sfx1.wav" },
              },
            ],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToSound(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--variants",
      "2",
      "--output",
      "mix.wav",
      "--stem",
      "music",
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("variants_num")).toBe("2");
    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual([
      "mix.0.wav",
      "mix.0.music.m4a",
      "mix.1.wav",
      "mix.1.music.m4a",
    ]);
  });

  it("writes a single unsuffixed file (plus stems) when outputs[] has exactly one entry", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-sound")
        ? json({ task_id: "vst2", status: "processing" })
        : json({
            task_id: "vst2",
            status: "succeeded",
            output_url: "https://cdn.example.com/sound.wav",
            output_type: "audio",
            music: { url: "https://cdn.example.com/music.m4a" },
            sfx: { url: "https://cdn.example.com/sfx.wav" },
            outputs: [
              {
                variant_index: 0,
                output_url: "https://cdn.example.com/sound.wav",
                output_type: "audio",
                output_bytes: 1,
                music: { url: "https://cdn.example.com/music.m4a" },
                sfx: { url: "https://cdn.example.com/sfx.wav" },
              },
            ],
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToSound(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--output",
      "mix.wav",
      "--stem",
      "music",
    ]);

    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual([
      "mix.wav",
      "mix.music.m4a",
    ]);
  });
});

describe("runVideoToVideoSound", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names the output from the video URL's extension", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-sound")
        ? json({ task_id: "t2", status: "processing" })
        : json({
            task_id: "t2",
            status: "succeeded",
            output_url: "https://cdn.example.com/scored.mp4",
            output_type: "video",
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToVideoSound(client, ["--video-url", "https://in.example.com/clip.mp4"]);

    expect(vi.mocked(writeFile).mock.calls[0]?.[0]).toBe("output.mp4");
  });

  it("exits with a shape-mismatch error naming video-to-video-sound when given music-shaped segments", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runVideoToVideoSound(client, [
        "--video-url",
        "https://in.example.com/clip.mp4",
        "--segments",
        '[{"start":0,"prompt":"footsteps","label":"intro"}]',
      ]),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      "sonilo: video-to-video-sound segments take {start, end, prompt} — got an object with keys start, prompt, label",
    );
  });

  it("also saves --stem files, named from the combined video output", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-sound")
        ? json({ task_id: "vst1", status: "processing" })
        : json({
            task_id: "vst1",
            status: "succeeded",
            output_url: "https://cdn.example.com/scored.mp4",
            output_type: "video",
            sfx: { url: "https://cdn.example.com/scored.sfx.wav" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToVideoSound(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--output",
      "scored.mp4",
      "--stem",
      "sfx",
    ]);

    const written = vi.mocked(writeFile).mock.calls.map((c) => c[0]);
    expect(written).toEqual(["scored.mp4", "scored.sfx.wav"]);
  });
});

describe("runVideoToVideoMusic", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("submits to /v1/video-to-video-music, polls, and writes the muxed video", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-music")
        ? json({ task_id: "vvm1", status: "processing" })
        : json({
            task_id: "vvm1",
            status: "succeeded",
            // Unlike video-to-video-sound, these endpoints return the result as
            // a `video` media object rather than a flat output_url.
            video: { url: "https://cdn.example.com/scored.mp4", content_type: "video/mp4" },
            duration_seconds: 4,
          }),
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToVideoMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--prompt",
      "tense synths",
      "--preserve-speech",
    ]);

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/video-to-video-music");
    const form = calls[0]!.init.body as FormData;
    expect(form.get("video_url")).toBe("https://in.example.com/clip.mp4");
    expect(form.get("prompt")).toBe("tense synths");
    expect(form.get("preserve_speech")).toBe("true");
    expect(fetchSpy).toHaveBeenCalledWith("https://cdn.example.com/scored.mp4", expect.anything());
    expect(vi.mocked(writeFile).mock.calls[0]?.[0]).toBe("output.mp4");
  });

  it("sends --isolate-vocals and omits both speech flags when neither is passed", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-music")
        ? json({ task_id: "vvm2", status: "processing" })
        : json({
            task_id: "vvm2",
            status: "succeeded",
            video: { url: "https://cdn.example.com/scored.mp4" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToVideoMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--isolate-vocals",
    ]);
    expect((calls[0]!.init.body as FormData).get("isolate_vocals")).toBe("true");
    expect((calls[0]!.init.body as FormData).has("preserve_speech")).toBe(false);

    calls.length = 0;
    await runVideoToVideoMusic(client, ["--video-url", "https://in.example.com/clip.mp4"]);
    const plain = calls[0]!.init.body as FormData;
    expect(plain.has("preserve_speech")).toBe(false);
    expect(plain.has("isolate_vocals")).toBe(false);
  });

  it("posts variants_num and writes one indexed video per variant", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-music")
        ? json({ task_id: "vvm4", status: "processing" })
        : json({
            task_id: "vvm4",
            status: "succeeded",
            videos: [
              { url: "https://cdn.example.com/v0.mp4" },
              { url: "https://cdn.example.com/v1.mp4" },
            ],
            video: { url: "https://cdn.example.com/v0.mp4" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToVideoMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--variants",
      "2",
      "--output",
      "scored.mp4",
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("variants_num")).toBe("2");
    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual([
      "scored.0.mp4",
      "scored.1.mp4",
    ]);
  });

  it("posts prompt_influence when passed (including 0) and omits it when absent", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-music")
        ? json({ task_id: "vvm5", status: "processing" })
        : json({
            task_id: "vvm5",
            status: "succeeded",
            video: { url: "https://cdn.example.com/scored.mp4" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(new Uint8Array([1])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToVideoMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--prompt-influence",
      "0",
    ]);
    // 0 is a meaningful value (the video leads entirely); a truthiness check
    // would silently fall back to the server's 0.5 default.
    expect((calls[0]!.init.body as FormData).get("prompt_influence")).toBe("0");

    calls.length = 0;
    await runVideoToVideoMusic(client, ["--video-url", "https://in.example.com/clip.mp4"]);
    expect((calls[0]!.init.body as FormData).has("prompt_influence")).toBe(false);
  });

  /* `ducking` is default-OFF server-side, so the flag that matters is the
   * opt-in one. --no-ducking predates the flip and still parses, sending the
   * explicit `false` that matches the default, so existing scripts do not
   * break. Unset must put nothing on the wire in either direction. */
  it.each([
    { argv: ["--ducking"], wire: "true" },
    { argv: ["--no-ducking"], wire: "false" },
    { argv: [], wire: null },
  ])("sends ducking=$wire for $argv", async ({ argv, wire }) => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-music")
        ? json({ task_id: "vvmd", status: "processing" })
        : json({
            task_id: "vvmd",
            status: "succeeded",
            video: { url: "https://cdn.example.com/scored.mp4" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToVideoMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      ...argv,
    ]);

    expect((calls[0]!.init.body as FormData).get("ducking")).toBe(wire);
  });

  it("rejects --ducking together with --no-ducking", async () => {
    const { client } = mockClient(() => json({ task_id: "vvmd2", status: "processing" }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      runVideoToVideoMusic(client, [
        "--video-url",
        "https://in.example.com/clip.mp4",
        "--ducking",
        "--no-ducking",
      ]),
    ).rejects.toThrow("process.exit");
  });

  it("honors --output over the URL-derived default", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-music")
        ? json({ task_id: "vvm3", status: "processing" })
        : json({
            task_id: "vvm3",
            status: "succeeded",
            video: { url: "https://cdn.example.com/scored.mp4" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToVideoMusic(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--output",
      "out/scored.mov",
    ]);

    expect(vi.mocked(writeFile).mock.calls[0]?.[0]).toBe("out/scored.mov");
  });

  it("exits when neither --video nor --video-url is given", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(runVideoToVideoMusic(client, ["--prompt", "x"])).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      "sonilo: pass exactly one of --video or --video-url",
    );
  });

  it("exits when both --video and --video-url are given", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runVideoToVideoMusic(client, [
        "--video",
        "clip.mp4",
        "--video-url",
        "https://in.example.com/clip.mp4",
      ]),
    ).rejects.toThrow("process.exit");
  });
});

describe("runVideoToVideoSfx", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("submits to /v1/video-to-video-sfx, polls, and writes the muxed video", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-sfx")
        ? json({ task_id: "vvs1", status: "processing" })
        : json({
            task_id: "vvs1",
            status: "succeeded",
            video: { url: "https://cdn.example.com/foley.mp4" },
          }),
    );
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runVideoToVideoSfx(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--prompt",
      "footsteps",
    ]);

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/video-to-video-sfx");
    const form = calls[0]!.init.body as FormData;
    expect(form.get("video_url")).toBe("https://in.example.com/clip.mp4");
    expect(form.get("prompt")).toBe("footsteps");
    expect(fetchSpy).toHaveBeenCalledWith("https://cdn.example.com/foley.mp4", expect.anything());
    expect(vi.mocked(writeFile).mock.calls[0]?.[0]).toBe("output.mp4");
  });

  it("sends --segments through to the request", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/video-to-video-sfx")
        ? json({ task_id: "vvs2", status: "processing" })
        : json({
            task_id: "vvs2",
            status: "succeeded",
            video: { url: "https://cdn.example.com/foley.mp4" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array([1])));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runVideoToVideoSfx(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--segments",
      '[{"start":0,"end":5,"prompt":"engine hum"}]',
    ]);

    const form = calls[0]!.init.body as FormData;
    expect(form.get("segments")).toBe(JSON.stringify([{ start: 0, end: 5, prompt: "engine hum" }]));
  });

  it("exits with a shape-mismatch error naming video-to-video-sfx when given music-shaped segments", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runVideoToVideoSfx(client, [
        "--video-url",
        "https://in.example.com/clip.mp4",
        "--segments",
        '[{"start":0,"prompt":"airy pads","label":"intro"}]',
      ]),
    ).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      "sonilo: video-to-video-sfx segments take {start, end, prompt} — got an object with keys start, prompt, label",
    );
  });

  it("exits when neither --video nor --video-url is given", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(runVideoToVideoSfx(client, ["--prompt", "x"])).rejects.toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      "sonilo: pass exactly one of --video or --video-url",
    );
  });

  it("exits when both --video and --video-url are given", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runVideoToVideoSfx(client, [
        "--video",
        "clip.mp4",
        "--video-url",
        "https://in.example.com/clip.mp4",
      ]),
    ).rejects.toThrow("process.exit");
  });
});

describe("variantOutputPath", () => {
  it("inserts the index before the extension", () => {
    expect(variantOutputPath("out/track.wav", 0)).toBe("out/track.0.wav");
    expect(variantOutputPath("track.wav", 2)).toBe("track.2.wav");
  });

  it("appends .<index> when the template has no extension", () => {
    expect(variantOutputPath("track", 1)).toBe("track.1");
  });

  it("does not mistake a dot in a directory name for an extension", () => {
    expect(variantOutputPath("v1.2/track", 1)).toBe("v1.2/track.1");
  });
});

describe("languageOutputPath", () => {
  it("inserts the language before the extension", () => {
    expect(languageOutputPath("out/clip.mp4", "es")).toBe("out/clip.es.mp4");
    expect(languageOutputPath("output.mp4", "zh_cn")).toBe("output.zh_cn.mp4");
  });

  it("appends .<lang>.mp4 when the template has no extension", () => {
    expect(languageOutputPath("clip", "fr")).toBe("clip.fr.mp4");
  });

  it("does not mistake a dot in a directory name for an extension", () => {
    expect(languageOutputPath("v1.2/clip", "de")).toBe("v1.2/clip.de.mp4");
  });

  it("takes the default extension proofread passes for an extension-less template", () => {
    expect(languageOutputPath("scripts/clip", "en", "srt")).toBe("scripts/clip.en.srt");
    // An explicit extension always wins over the default.
    expect(languageOutputPath("scripts/clip.srt", "en", "srt")).toBe("scripts/clip.en.srt");
  });
});

describe("parseDubbingArgs", () => {
  it("splits --languages on commas and trims", () => {
    const { params } = parseDubbingArgs([
      "--video-url",
      "https://x/v.mp4",
      "--languages",
      "es, fr ,de",
    ]);
    expect(params.languages).toEqual(["es", "fr", "de"]);
    expect(params.videoUrl).toBe("https://x/v.mp4");
  });

  it("leaves languages undefined when the flag is absent", () => {
    const { params } = parseDubbingArgs(["--video-url", "https://x/v.mp4"]);
    expect(params.languages).toBeUndefined();
  });

  it("parses --timeout as a number", () => {
    const { timeout } = parseDubbingArgs(["--video-url", "https://x/v.mp4", "--timeout", "5000"]);
    expect(timeout).toBe(5000);
  });

  it("leaves timeout undefined when the flag is absent", () => {
    const { timeout } = parseDubbingArgs(["--video-url", "https://x/v.mp4"]);
    expect(timeout).toBeUndefined();
  });

  it("collects repeated --subtitle flags into one map", () => {
    const { params } = parseDubbingArgs([
      "--video-url",
      "https://x/v.mp4",
      "--languages",
      "ja,es",
      "--subtitle",
      "ja=scripts/ja.srt",
      "--subtitle",
      "es=https://x/es.vtt",
      "--export-srt",
    ]);
    expect(params.subtitles).toEqual({ ja: "scripts/ja.srt", es: "https://x/es.vtt" });
    expect(params.exportSrt).toBe(true);
  });

  it("leaves subtitles and exportSrt undefined when the flags are absent", () => {
    const { params } = parseDubbingArgs(["--video-url", "https://x/v.mp4"]);
    expect(params.subtitles).toBeUndefined();
    expect(params.exportSrt).toBeUndefined();
  });

  it("refuses an --output ending in .srt with --export-srt, which would overwrite the video", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    expect(() =>
      parseDubbingArgs([
        "--video-url",
        "https://x/v.mp4",
        "--subtitle",
        "es=es.srt",
        "--export-srt",
        "--output",
        "clip.SRT",
      ]),
    ).toThrow("process.exit");
    vi.restoreAllMocks();
  });

  it("allows an --output ending in .srt when no SRT is being exported", () => {
    const { output } = parseDubbingArgs(["--video-url", "https://x/v.mp4", "--output", "clip.srt"]);
    expect(output).toBe("clip.srt");
  });

  it("turns --no-lipsync into an explicit false", () => {
    const { params } = parseDubbingArgs(["--video-url", "https://x/v.mp4", "--no-lipsync"]);
    expect(params.lipsync).toBe(false);
  });

  it("leaves lipsync undefined when the flag is absent, so the server default (on) applies", () => {
    const { params } = parseDubbingArgs(["--video-url", "https://x/v.mp4"]);
    expect(params.lipsync).toBeUndefined();
  });
});

describe("parseSubtitles", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns undefined when the flag was never passed", () => {
    expect(parseSubtitles(undefined)).toBeUndefined();
  });

  it("splits on the first = so a signed URL keeps its query string", () => {
    expect(parseSubtitles(["es=https://x/es.vtt?sig=abc=def"])).toEqual({
      es: "https://x/es.vtt?sig=abc=def",
    });
  });

  it("exits on a value with no = at all", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    expect(() => parseSubtitles(["ja.srt"])).toThrow("process.exit");
  });

  it("exits when the same language is given twice", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    expect(() => parseSubtitles(["ja=a.srt", "ja=b.srt"])).toThrow("process.exit");
  });
});

describe("subtitleOutputPath", () => {
  it("puts the .srt beside its video", () => {
    expect(subtitleOutputPath("out/clip.es.mp4")).toBe("out/clip.es.srt");
  });

  it("appends .srt when the video path has no extension", () => {
    expect(subtitleOutputPath("v1.2/clip")).toBe("v1.2/clip.srt");
  });
});

describe("subtitleExportLines", () => {
  it("tolerates an alignment loss sent as a string or as a number", () => {
    expect(
      subtitleExportLines({
        task_id: "db1",
        status: "succeeded",
        subtitle_export: {
          ja: { status: "exported", alignment_loss: "0.365" },
          es: { status: "exported", alignment_loss: 0.21 },
        },
      }),
    ).toEqual(["es: subtitles exported, alignment loss 0.21", "ja: subtitles exported, alignment loss 0.365"]);
  });

  it("reports a blocked export, which still delivered its video", () => {
    expect(
      subtitleExportLines({
        task_id: "db1",
        status: "succeeded",
        subtitle_export: { ja: { status: "blocked", error: "cue drift too large" } },
      }),
    ).toEqual(["ja: subtitles blocked — cue drift too large"]);
  });

  it("is empty when no scripts were sent", () => {
    expect(subtitleExportLines({ task_id: "db1", status: "succeeded" })).toEqual([]);
  });
});

describe("subtitlePreflightLines", () => {
  it("names the status and how many of the caller's lines were changed", () => {
    expect(
      subtitlePreflightLines({
        task_id: "db1",
        status: "succeeded",
        subtitle_preflight: {
          ja: { status: "review_required", cue_count: "5", changes_count: "2" },
          es: { status: "ok", changes_count: 0 },
        },
      }),
    ).toEqual([
      "es: script ok, 0 change(s) to your lines",
      "ja: script review_required, 2 change(s) to your lines",
    ]);
  });

  it("is empty when no scripts were sent", () => {
    expect(subtitlePreflightLines({ task_id: "db1", status: "succeeded" })).toEqual([]);
  });
});

describe("runDubbing", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes one file per language, named from the --output template", async () => {
    // `json()` from ./helpers.js takes no status argument, and `download()`
    // defaults to globalThis.fetch rather than the client's injected fetch —
    // so the result URLs are served by a spy on globalThis.fetch, exactly as
    // the runVideoToSound test above does.
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/dubbing")
        ? json({ task_id: "db1", status: "processing" })
        : json({
            task_id: "db1",
            status: "succeeded",
            outputs: {
              es: "https://cdn.example.com/es.mp4",
              fr: "https://cdn.example.com/fr.mp4",
            },
          }),
    );
    // A fresh Response per call: runDubbing downloads once per language, and
    // a Response body can only be read once, so reusing a single instance
    // (mockResolvedValue) would throw "Body has already been read" on the
    // second download.
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    // `vi.restoreAllMocks()` in afterEach does not reset a vi.mock-factory
    // vi.fn like `writeFile` — its call history accumulates across tests in
    // this file, so clear it here or `toContain` below could pass even if
    // the function wrote extra, unwanted files.
    vi.mocked(writeFile).mockClear();

    await runDubbing(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--languages",
      "es,fr",
      "--output",
      "out/clip.mp4",
    ]);

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/dubbing");
    const written = vi.mocked(writeFile).mock.calls.map((c) => c[0]);
    expect(written).toHaveLength(2);
    expect(written).toContain("out/clip.es.mp4");
    expect(written).toContain("out/clip.fr.mp4");
  });

  it("reports the free 15-second preview beside the file it wrote", async () => {
    const message =
      "Free preview: the first 15 seconds of your 60-second video, in 1 language. " +
      "Translating the full video costs $3.49 — add funds at https://platform.sonilo.com/dashboard/billing";
    const { client } = mockClient((url) =>
      url.endsWith("/v1/dubbing")
        ? json({ task_id: "db2", status: "processing" })
        : json({
            task_id: "db2",
            status: "succeeded",
            outputs: { ja: "https://cdn.example.com/ja.mp4" },
            duration_seconds: 15,
            trial_preview: {
              preview_seconds: 15,
              source_duration_seconds: 60,
              trimmed: true,
              languages: 1,
              full_video_cost_usd: 3.49,
              message,
            },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runDubbing(client, ["--video-url", "https://in.example.com/clip.mp4", "--languages", "ja"]);

    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toHaveLength(1);
    expect(error).toHaveBeenCalledWith(message);
  });

  it("exits when neither --video nor --video-url is given", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(runDubbing(client, ["--languages", "es"])).rejects.toThrow("process.exit");
  });

  it("waits with the dubbing-specific default timeout when --timeout is not given", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/dubbing") ? json({ task_id: "db2", status: "processing" }) : json({}),
    );
    const waitSpy = vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "db2",
      status: "succeeded",
      outputs: { es: "https://cdn.example.com/es.mp4" },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    vi.mocked(writeFile).mockClear();

    await runDubbing(client, ["--video-url", "https://in.example.com/clip.mp4"]);

    expect(waitSpy).toHaveBeenCalledWith("db2", { timeout: DUBBING_WAIT_TIMEOUT_MS });
  });

  it("parses --timeout and forwards it to tasks.wait, overriding the default", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/dubbing") ? json({ task_id: "db3", status: "processing" }) : json({}),
    );
    const waitSpy = vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "db3",
      status: "succeeded",
      outputs: { es: "https://cdn.example.com/es.mp4" },
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    vi.mocked(writeFile).mockClear();

    await runDubbing(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--timeout",
      "5000",
    ]);

    expect(waitSpy).toHaveBeenCalledWith("db3", { timeout: 5000 });
  });

  it("writes an .srt beside each video and reports every export status", async () => {
    // `fr` is exported, `es` was blocked: the blocked language still gets its
    // dubbed video, is simply absent from `subtitles`, and must still be
    // accounted for in the printed summary.
    const { client } = mockClient((url) =>
      url.endsWith("/v1/dubbing")
        ? json({ task_id: "db4", status: "processing" })
        : json({
            task_id: "db4",
            status: "succeeded",
            outputs: {
              es: "https://cdn.example.com/es.mp4",
              fr: "https://cdn.example.com/fr.mp4",
            },
            subtitles: { fr: "https://cdn.example.com/fr.srt" },
            subtitle_preflight: {
              es: { status: "ok", changes_count: "0" },
              fr: { status: "review_required", changes_count: "3" },
            },
            subtitle_export: {
              es: { status: "blocked", error: "alignment failed" },
              fr: { status: "exported", alignment_loss: "0.365" },
            },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line) => {
      errors.push(String(line));
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runDubbing(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--languages",
      "es,fr",
      "--subtitle",
      "es=https://x/es.srt",
      "--subtitle",
      "fr=https://x/fr.srt",
      "--export-srt",
      "--output",
      "out/clip.mp4",
    ]);

    const written = vi.mocked(writeFile).mock.calls.map((c) => c[0]);
    expect(written).toEqual(["out/clip.es.mp4", "out/clip.fr.mp4", "out/clip.fr.srt"]);
    expect(errors).toContain("fr: subtitles exported, alignment loss 0.365");
    expect(errors).toContain("es: subtitles blocked — alignment failed");
    // A review_required preflight means the pipeline rewrote lines the caller
    // submitted; that has to reach the terminal, not just the envelope.
    expect(errors).toContain("fr: script review_required, 3 change(s) to your lines");
    expect(errors).toContain("es: script ok, 0 change(s) to your lines");
  });
});

describe("parseProofreadArgs", () => {
  it("splits --languages on commas and trims", () => {
    const { params } = parseProofreadArgs([
      "--video-url",
      "https://x/v.mp4",
      "--languages",
      "ja, zh_cn ,fr",
    ]);
    expect(params.languages).toEqual(["ja", "zh_cn", "fr"]);
    expect(params.videoUrl).toBe("https://x/v.mp4");
  });

  it("leaves languages undefined when the flag is absent — the transcript alone", () => {
    const { params } = parseProofreadArgs(["--video-url", "https://x/v.mp4"]);
    expect(params.languages).toBeUndefined();
  });

  it("passes --source-language through as the hint", () => {
    const { params } = parseProofreadArgs([
      "--video",
      "clip.mp4",
      "--source-language",
      "en",
    ]);
    expect(params.sourceLanguage).toBe("en");
    expect(params.video).toBe("clip.mp4");
  });

  it("leaves sourceLanguage undefined when the flag is absent", () => {
    const { params } = parseProofreadArgs(["--video-url", "https://x/v.mp4"]);
    expect(params.sourceLanguage).toBeUndefined();
  });

  it("parses --timeout as a number and leaves it undefined otherwise", () => {
    expect(
      parseProofreadArgs(["--video-url", "https://x/v.mp4", "--timeout", "5000"]).timeout,
    ).toBe(5000);
    expect(parseProofreadArgs(["--video-url", "https://x/v.mp4"]).timeout).toBeUndefined();
  });

  it("exits when neither or both video sources are given", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    expect(() => parseProofreadArgs([])).toThrow("process.exit");
    expect(() =>
      parseProofreadArgs(["--video", "clip.mp4", "--video-url", "https://x/v.mp4"]),
    ).toThrow("process.exit");
    vi.restoreAllMocks();
  });
});

describe("proofreadWarningLines", () => {
  it("names the cue and appends the measurement the code brought with it", () => {
    expect(
      proofreadWarningLines({
        task_id: "pr1",
        status: "succeeded",
        warnings: {
          fr: [
            {
              cue: 33,
              code: "high_text_speed",
              severity: "warning",
              characters_per_second: 26.92,
            },
          ],
        },
      }),
    ).toEqual([
      "Warning fr: high_text_speed (warning) at cue 33 — characters_per_second=26.92",
    ]);
  });

  it("falls back to the whole script when an issue carries no cue", () => {
    expect(
      proofreadWarningLines({
        task_id: "pr1",
        status: "succeeded",
        warnings: { ja: [{ code: "odd", severity: "info" }] },
      }),
    ).toEqual(["Warning ja: odd (info) at script"]);
  });

  it("is empty when the task reported no warnings at all", () => {
    expect(proofreadWarningLines({ task_id: "pr1", status: "succeeded" })).toEqual([]);
    expect(
      proofreadWarningLines({ task_id: "pr1", status: "succeeded", warnings: {} }),
    ).toEqual([]);
  });
});

describe("runProofread", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes one .srt per language, creates the directory, and prints the summary", async () => {
    const { client, calls } = mockClient((url) =>
      url.endsWith("/v1/proofread")
        ? json({ task_id: "pr1", status: "processing" })
        : json({
            task_id: "pr1",
            type: "proofread",
            status: "succeeded",
            duration_seconds: 206.32,
            source_language: "en",
            // The source language comes back alongside the requested target.
            subtitles: {
              en: "https://cdn.example.com/en.srt",
              fr: "https://cdn.example.com/fr.srt",
            },
            cue_count: 65,
            warnings: {
              fr: [
                {
                  cue: 33,
                  code: "high_text_speed",
                  severity: "warning",
                  characters_per_second: 26.92,
                },
              ],
            },
          }),
    );
    // A fresh Response per call: one download per language, and a body can
    // only be read once.
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line) => {
      errors.push(String(line));
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    // A real temp root, because mkdir is NOT mocked here: the point of the
    // assertion below is that a missing directory really is created.
    const root = mkdtempSync(join(tmpdir(), "sonilo-proofread-"));
    const template = join(root, "scripts", "clip.srt");
    await runProofread(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--languages",
      "fr",
      "--output",
      template,
    ]);

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/proofread");
    expect(existsSync(join(root, "scripts"))).toBe(true);
    const written = vi.mocked(writeFile).mock.calls.map((c) => c[0]);
    expect(written).toEqual([
      join(root, "scripts", "clip.en.srt"),
      join(root, "scripts", "clip.fr.srt"),
    ]);
    expect(errors).toContain("Source language: en");
    expect(errors).toContain("Cues: 65");
    expect(errors).toContain(
      "Warning fr: high_text_speed (warning) at cue 33 — characters_per_second=26.92",
    );
    rmSync(root, { recursive: true, force: true });
  });

  it("defaults --output to proofread.srt", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/proofread")
        ? json({ task_id: "pr2", status: "processing" })
        : json({
            task_id: "pr2",
            status: "succeeded",
            source_language: "ja",
            subtitles: { ja: "https://cdn.example.com/ja.srt" },
          }),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runProofread(client, ["--video-url", "https://in.example.com/clip.mp4"]);

    expect(vi.mocked(writeFile).mock.calls.map((c) => c[0])).toEqual(["proofread.ja.srt"]);
  });

  it("waits with the SDK's own default timeout, not dubbing's two hours", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/proofread") ? json({ task_id: "pr3", status: "processing" }) : json({}),
    );
    const waitSpy = vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "pr3",
      status: "succeeded",
      subtitles: { en: "https://cdn.example.com/en.srt" },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runProofread(client, ["--video-url", "https://in.example.com/clip.mp4"]);

    expect(waitSpy).toHaveBeenCalledWith("pr3", {});
  });

  it("forwards --timeout to tasks.wait", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/proofread") ? json({ task_id: "pr4", status: "processing" }) : json({}),
    );
    const waitSpy = vi.spyOn(client.tasks, "wait").mockResolvedValue({
      task_id: "pr4",
      status: "succeeded",
      subtitles: { en: "https://cdn.example.com/en.srt" },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(new Uint8Array([1, 2, 3])),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(writeFile).mockClear();

    await runProofread(client, [
      "--video-url",
      "https://in.example.com/clip.mp4",
      "--timeout",
      "5000",
    ]);

    expect(waitSpy).toHaveBeenCalledWith("pr4", { timeout: 5000 });
  });

  it("exits when the finished task carries no subtitle files", async () => {
    const { client } = mockClient((url) =>
      url.endsWith("/v1/proofread")
        ? json({ task_id: "pr5", status: "processing" })
        : json({ task_id: "pr5", status: "succeeded", subtitles: {} }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runProofread(client, ["--video-url", "https://in.example.com/clip.mp4"]),
    ).rejects.toThrow("process.exit");
  });
});

describe("runAccount", () => {
  it("fetches /v1/account/services and prints the JSON body", async () => {
    const services = {
      available_services: ["text_to_music"],
      rpm_limit: 60,
      concurrency_limit: 5,
      discount_factor: 1,
      max_upload_size_mb: 300,
    };
    const { client, calls } = mockClient(() => json(services));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await runAccount(client);

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/account/services");
    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(services, null, 2));
    logSpy.mockRestore();
  });

  it("prints the free-trial summary on stderr, leaving stdout pure JSON", async () => {
    const services = {
      available_services: ["text_to_music", "video_to_music"],
      rpm_limit: 60,
      concurrency_limit: 5,
      discount_factor: 1,
      max_upload_size_mb: 300,
      trial: {
        text_to_music: { granted: 2, used: 1, remaining: 1 },
        video_to_music: { granted: 1, used: 1, remaining: 0 },
      },
    };
    const { client } = mockClient(() => json(services));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await runAccount(client);

    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(services, null, 2));
    expect(errSpy).toHaveBeenCalledWith(
      "Free trial: text-to-music 1/2 left, video-to-music 0/1 left",
    );
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it("prints no summary when no free calls are granted", async () => {
    const services = {
      available_services: ["text_to_music"],
      rpm_limit: 60,
      concurrency_limit: 5,
      discount_factor: 1,
      max_upload_size_mb: 300,
      trial: { text_to_music: { granted: 0, used: 0, remaining: 0 } },
    };
    const { client } = mockClient(() => json(services));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await runAccount(client);

    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(services, null, 2));
    expect(errSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it("prints no summary when the account has no trial field", async () => {
    const { client } = mockClient(() =>
      json({
        available_services: ["text_to_music"],
        rpm_limit: 60,
        concurrency_limit: 5,
        discount_factor: 1,
        max_upload_size_mb: 300,
      }),
    );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await runAccount(client);

    expect(errSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});

describe("formatTrialSummary", () => {
  it("returns undefined for an absent or empty allowance", () => {
    expect(formatTrialSummary(undefined)).toBeUndefined();
    expect(formatTrialSummary({})).toBeUndefined();
  });

  // Accounts get a free credit, not free calls, so every `granted` is 0. A
  // "0/0 left" line would read as "you cannot use this".
  it("returns undefined when no free calls are granted", () => {
    expect(
      formatTrialSummary({ text_to_music: { granted: 0, used: 0, remaining: 0 } }),
    ).toBeUndefined();
  });

  it("leaves out services without free calls", () => {
    expect(
      formatTrialSummary({
        text_to_music: { granted: 0, used: 0, remaining: 0 },
        video_to_music: { granted: 1, used: 1, remaining: 0 },
      }),
    ).toBe("Free trial: video-to-music 0/1 left");
  });

  it("spells service keys the way the endpoints do", () => {
    expect(
      formatTrialSummary({ video_to_video_sound: { granted: 1, used: 0, remaining: 1 } }),
    ).toBe("Free trial: video-to-video-sound 1/1 left");
  });
});

describe("runUsage", () => {
  it("omits the days query param when not given", async () => {
    const { client, calls } = mockClient(() =>
      json({ summary: {}, daily: [] }),
    );
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runUsage(client, undefined);

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/account/usage");
  });

  it("passes --days through as a query param", async () => {
    const { client, calls } = mockClient(() =>
      json({ summary: {}, daily: [] }),
    );
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runUsage(client, "7");

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/account/usage?days=7");
  });
});

describe("runTasksGet", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches the task and prints it", async () => {
    const task = { task_id: "abc123", status: "succeeded" };
    const { client, calls } = mockClient(() => json(task));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await runTasksGet(client, "abc123");

    expect(calls[0]?.url).toBe("https://api.sonilo.com/v1/tasks/abc123");
    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(task, null, 2));
  });

  it("exits with an error when no task id is given", async () => {
    const { client } = mockClient(() => json({}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(runTasksGet(client, undefined)).rejects.toThrow("process.exit");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

describe("runTasksWait", () => {
  it("polls until the task succeeds and prints the result", async () => {
    let calls = 0;
    const { client } = mockClient(() => {
      calls += 1;
      return json(
        calls < 2
          ? { task_id: "abc123", status: "processing" }
          : { task_id: "abc123", status: "succeeded" },
      );
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await runTasksWait(client, "abc123", { pollInterval: 0 });

    expect(logSpy).toHaveBeenCalledWith(
      JSON.stringify({ task_id: "abc123", status: "succeeded" }, null, 2),
    );
  });
});

describe("buildClient", () => {
  const ORIGINAL_ENV_KEY = process.env.SONILO_API_KEY;
  const ORIGINAL_ENV_URL = process.env.SONILO_API_URL;
  let tmpDir: string;

  function credFile(): string {
    tmpDir = mkdtempSync(join(tmpdir(), "sonilo-buildclient-"));
    return join(tmpDir, "credentials.json");
  }

  function sample(overrides: Partial<StoredCredential> = {}): StoredCredential {
    return {
      api_key: "sk-stored",
      key_id: "key-0",
      account_id: "acct-0",
      account_name: "Acme",
      expires_at: "2099-01-01T00:00:00Z",
      created_at: "2026-08-01T00:00:00Z",
      created_by: "sonilo-cli/0.10.0",
      ...overrides,
    };
  }

  afterEach(() => {
    // buildClient() reads process.env.SONILO_API_KEY directly, so a leaked
    // stub here would silently change the behavior of unrelated tests that
    // run later in the same file.
    if (ORIGINAL_ENV_KEY === undefined) {
      delete process.env.SONILO_API_KEY;
    } else {
      process.env.SONILO_API_KEY = ORIGINAL_ENV_KEY;
    }
    if (ORIGINAL_ENV_URL === undefined) {
      delete process.env.SONILO_API_URL;
    } else {
      process.env.SONILO_API_URL = ORIGINAL_ENV_URL;
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  // SoniloClient keeps its api key private, and captures a bound reference
  // to globalThis.fetch at construction time (so spying on fetch *after*
  // buildClient runs would not be observed by the client). The only
  // externally observable proof of which key buildClient picked is the
  // Authorization header on an actual request, so the fetch spy has to be in
  // place before buildClient() constructs the client.
  async function authorizationHeader(
    build: () => SoniloClient,
  ): Promise<string | null> {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
    const client = build();
    await client.account.services();
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    return new Headers(init.headers).get("Authorization");
  }

  it("prefers --api-key over both SONILO_API_KEY and a stored credential", async () => {
    const path = credFile();
    writeCredential("https://api.sonilo.com", sample(), path);
    process.env.SONILO_API_KEY = "sk-env";

    await expect(authorizationHeader(() => buildClient("sk-flag", path))).resolves.toBe(
      "Bearer sk-flag",
    );
  });

  it("prefers SONILO_API_KEY over a stored credential (the compatibility guarantee)", async () => {
    const path = credFile();
    writeCredential("https://api.sonilo.com", sample(), path);
    process.env.SONILO_API_KEY = "sk-env";

    await expect(authorizationHeader(() => buildClient(undefined, path))).resolves.toBe(
      "Bearer sk-env",
    );
  });

  it("falls back to the stored credential when neither flag nor env is set", async () => {
    const path = credFile();
    writeCredential("https://api.sonilo.com", sample({ api_key: "sk-stored-only" }), path);
    delete process.env.SONILO_API_KEY;

    await expect(authorizationHeader(() => buildClient(undefined, path))).resolves.toBe(
      "Bearer sk-stored-only",
    );
  });

  it("fails with the three-tier error when no credential is available anywhere", () => {
    const path = credFile();
    delete process.env.SONILO_API_KEY;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    expect(() => buildClient(undefined, path)).toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      'sonilo: no API key — run "sonilo login", or pass --api-key <key>, or set the SONILO_API_KEY environment variable',
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("fails without constructing a client when the stored credential has expired", () => {
    const path = credFile();
    writeCredential(
      "https://api.sonilo.com",
      sample({ expires_at: "2020-01-01T00:00:00Z" }),
      path,
    );
    delete process.env.SONILO_API_KEY;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    expect(() => buildClient(undefined, path)).toThrow("process.exit");
    expect(console.error).toHaveBeenCalledWith(
      'sonilo: your sonilo login expired — run "sonilo login" again',
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("sends requests to SONILO_API_URL, not the SDK's hardcoded prod default", async () => {
    const path = credFile();
    const staging = "https://api.staging.sonilo.com";
    process.env.SONILO_API_URL = staging;
    writeCredential(staging, sample({ api_key: "sk-staging" }), path);
    delete process.env.SONILO_API_KEY;

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
    const client = buildClient(undefined, path);
    await client.account.services();

    expect(fetchSpy.mock.calls[0]?.[0]).toBe(`${staging}/v1/account/services`);
  });
});

describe("runAuthCommand", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a denied login surfaces via the fail path, no re-throw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runAuthCommand(() => {
        throw new Error("sign-in was denied in the browser — nothing was granted");
      }),
    ).rejects.toThrow("process.exit");

    expect(console.error).toHaveBeenCalledWith(
      "sonilo: sign-in was denied in the browser — nothing was granted",
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("lets a rejected async command through the same fail path", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });

    await expect(
      runAuthCommand(async () => {
        throw new Error("too many sign-in attempts right now — wait a minute and run sonilo login again");
      }),
    ).rejects.toThrow("process.exit");

    expect(console.error).toHaveBeenCalledWith(
      "sonilo: too many sign-in attempts right now — wait a minute and run sonilo login again",
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("does not intercept success", async () => {
    await expect(runAuthCommand(() => {})).resolves.toBeUndefined();
  });
});
