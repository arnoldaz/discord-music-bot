import { Category, ResponseError, Segment, SponsorBlock } from "sponsorblock-api";
import { log, LogLevel } from "./logger";
import { Seconds } from "./timeFormat";

import { promisify } from "util";
import { execFile } from "child_process";
import { getBinaryPath } from "./localFiles";

export interface SearchData {
    id: string;
    title: string;
    duration: Seconds;
    thumbnailUrl: string;
    blockedSegmentData: BlockedSegmentData;
}

interface BlockedSegmentData {
    startSegmentEndTime?: Seconds;
    endSegmentStartTime?: Seconds;
}

const execFileAsync = promisify(execFile);

/**
 * Searches YouTube with a query or direct URL to get relevant video data.
 * @param query Query string or URL.
 * @returns List of all search data if playlist, list with single video search data otherwise.
 */
export async function search(query: string): Promise<SearchData[]> {
    log(`Searching for query '${query}'`, LogLevel.Info);

    const input = isQueryUrl(query)
        ? query
        : `ytsearch1:${query}`;

    log(`Input is '${input}'`, LogLevel.Info);

    const { stdout } = await execFileAsync(
        getBinaryPath("yt-dlp.exe"),
        [
            "--js-runtimes", "node",
            "--cookies-from-browser", "firefox",
            input,
            "--no-playlist",
            "--print", "%(id)s",
            "--print", "%(title)s",
            "--print", "%(duration)s",
            "--print", "%(thumbnail)s"
        ],
        { encoding: "utf8", windowsHide: true }
    );

    const lines = stdout.trim().split("\n");
    if (lines.length == 0)
        return [];

    const id = lines[0];
    const title = lines[1] || "Unknown title";
    const duration = lines[2] && !Number.isNaN(lines[2]) ? Number(lines[2]) : Infinity;
    const thumbnail = lines[3] ? lines[3] : "";
    
    log(`Found info: '${title}' | '${id}' | '${duration}' | '${thumbnail}'`, LogLevel.Info);

    return [
        {
            id,
            title,
            duration: Number(duration),
            thumbnailUrl: thumbnail,
            blockedSegmentData: await getBlockedSegments(id, Number(duration)),
        }
    ];
}

const VALID_HOSTS = ["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"]

function isQueryUrl(query: string): boolean {
    try {
        const url = new URL(query.trim());
        return VALID_HOSTS.includes(url.hostname.toLowerCase());
    }
    catch (error: unknown) {
        return false;
    }
}

/** List of all Sponsor Block categories to block. */
const allCategories: Category[] = ["sponsor", "intro", "outro", "interaction", "selfpromo", "music_offtopic", "preview"];
/** Maximum deviation in seconds for Sponsor Block segments, since user submitted segments are not precise. */
const maxDeviation = 2;
/** Singleton Sponsor Block instance. */
const sponsorBlockInstance = new SponsorBlock(process.env.SPONSOR_BLOCK_USER_ID ?? "")

/**
 * Get start and end blocked segment timings from SponsorBlock API.
 * @param videoId YouTube video ID.
 * @param videoDurationInSeconds Video duration in seconds.
 * @returns Start and end blocked segment data.
 */
async function getBlockedSegments(videoId?: string, videoDurationInSeconds?: number): Promise<BlockedSegmentData> {
    if (!videoId || !videoDurationInSeconds) {
        log(`Impossible to get blocked segments for video: ${videoId} (${videoDurationInSeconds})`, LogLevel.Error);
        return {};
    }

    let segments: Segment[] = [];
    try {
        segments = await sponsorBlockInstance.getSegments(videoId, allCategories);
    }
    catch (error: unknown) {
        if (error instanceof ResponseError && error.status == 404)
            log(`No SponsorBlock segments found for video: ${videoId}`, LogLevel.Debug);
        else
            log(`SponsorBlock threw an error: ${error}`, LogLevel.Error);
    }

    const startSegment = segments.find(segment => segment.startTime < maxDeviation);
    const endSegment = segments.find(segment => segment.endTime > videoDurationInSeconds - maxDeviation);

    log(`SponsorBlock segments: start at "${JSON.stringify(startSegment)}", end at "${JSON.stringify(endSegment)}"`, LogLevel.Debug);

    return {
        startSegmentEndTime: startSegment?.endTime,
        endSegmentStartTime: endSegment?.startTime,
    };
}

