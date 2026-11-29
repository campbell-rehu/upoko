import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import {
  hasValidEmbeddedChapters,
  processAudioFile,
} from "../src/core/processors/audioProcessor.js";
import { FFmpegService } from "../src/core/services/ffmpegService.js";

const require = createRequire(import.meta.url);
const ffmpegPath: string = process.env.FFMPEG_PATH || require("ffmpeg-static");
const ffprobeStatic = require("ffprobe-static");
const ffprobePath: string = process.env.FFPROBE_PATH ||
  (typeof ffprobeStatic === "string" ? ffprobeStatic : ffprobeStatic.path);
let tempDir: string;

async function runFfmpeg(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const ffmpeg = spawn(ffmpegPath, args);
    let stderr = "";
    ffmpeg.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg fixture generation failed (${code}): ${stderr}`));
      }
    });
  });
}

async function readFormatTags(audioPath: string): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    const ffprobe = spawn(ffprobePath, [
      "-v", "error",
      "-show_entries", "format_tags",
      "-of", "json",
      audioPath,
    ]);
    let stdout = "";
    let stderr = "";
    ffprobe.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    ffprobe.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    ffprobe.on("error", reject);
    ffprobe.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`FFprobe failed (${code}): ${stderr}`));
        return;
      }
      resolve(JSON.parse(stdout).format.tags ?? {});
    });
  });
}

async function createAudiobookFixture(
  extension: ".m4a" | ".m4b",
  includeChapters = true,
): Promise<string> {
  const audioPath = path.join(tempDir, `fixture${extension}`);
  const args = [
    "-v", "error",
    "-f", "lavfi", "-t", "2", "-i", "anullsrc=r=44100:cl=mono",
  ];
  if (includeChapters) {
    const chapterMetadataPath = path.join(tempDir, `chapters-${extension}.ffmeta`);
    await fs.writeFile(
      chapterMetadataPath,
      [
        ";FFMETADATA1",
        "[CHAPTER]",
        "TIMEBASE=1/1000",
        "START=0",
        "END=2000",
        "title=Original chapter",
        "",
      ].join("\n"),
    );
    args.push("-f", "ffmetadata", "-i", chapterMetadataPath);
  }
  args.push("-map", "0:a:0");
  if (includeChapters) {
    args.push("-map_chapters", "1");
  }
  args.push("-c:a", "aac", "-f", "mp4", "-y", audioPath);
  await runFfmpeg(args);
  return audioPath;
}

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "upoko-m4b-test-"));
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

test("valid embedded chapters are detected and updated when tagging an M4B", async () => {
  const audioPath = await createAudiobookFixture(".m4b");
  assert.equal(await hasValidEmbeddedChapters(audioPath), true);

  await processAudioFile(false, audioPath, {
    title: "Updated audiobook",
    album: "Updated audiobook",
    chapter: [
      {
        startTimeMs: 0,
        endTimeMs: 2000,
        tags: { title: "Updated chapter" },
      },
    ],
  });

  const chapters = await FFmpegService.extractChaptersFromM4B(audioPath);
  assert.equal(chapters?.length, 1);
  assert.equal(chapters?.[0].title, "Updated chapter");
  assert.equal((await readFormatTags(audioPath)).title, "Updated audiobook");
  await FFmpegService.getAudioInfo(audioPath);
});

test("valid embedded chapters are detected and updated when tagging an M4A", async () => {
  const audioPath = await createAudiobookFixture(".m4a");
  assert.equal(await hasValidEmbeddedChapters(audioPath), true);

  await processAudioFile(false, audioPath, {
    title: "Updated audiobook",
    chapter: [
      {
        startTimeMs: 0,
        endTimeMs: 2000,
        tags: { title: "Updated chapter" },
      },
    ],
  });

  const chapters = await FFmpegService.extractChaptersFromM4B(audioPath);
  assert.equal(chapters?.[0].title, "Updated chapter");
  assert.equal((await readFormatTags(audioPath)).title, "Updated audiobook");
});

test("existing chapters are retained when no replacement chapter metadata is supplied", async () => {
  const audioPath = await createAudiobookFixture(".m4b");
  await processAudioFile(false, audioPath, { title: "Updated audiobook" });

  const chapters = await FFmpegService.extractChaptersFromM4B(audioPath);
  assert.equal(chapters?.[0].title, "Original chapter");
});

test("an explicit empty chapter list clears existing chapters", async () => {
  const audioPath = await createAudiobookFixture(".m4b");
  await processAudioFile(false, audioPath, { chapter: [] });

  assert.equal(await FFmpegService.extractChaptersFromM4B(audioPath), null);
});

test("files without chapters can be enriched with Audible chapter metadata", async () => {
  const audioPath = await createAudiobookFixture(".m4b", false);
  assert.equal(await hasValidEmbeddedChapters(audioPath), false);

  await processAudioFile(false, audioPath, {
    chapter: [
      {
        startTimeMs: 0,
        endTimeMs: 2000,
        tags: { title: "Added chapter" },
      },
    ],
  });

  const chapters = await FFmpegService.extractChaptersFromM4B(audioPath);
  assert.equal(chapters?.[0].title, "Added chapter");
});

test("FFmpeg metadata-write failures leave the original M4B file untouched", async () => {
  const audioPath = await createAudiobookFixture(".m4b");
  const original = await fs.readFile(audioPath);

  await assert.rejects(
    processAudioFile(false, audioPath, {
      title: "Should not be written",
      image: {
        mime: "image/jpeg",
        imageBuffer: Buffer.from("not an image"),
      },
    }),
    /FFmpeg metadata addition failed/,
  );

  assert.deepEqual(await fs.readFile(audioPath), original);
});
