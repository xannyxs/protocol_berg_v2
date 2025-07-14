import { join } from "path";
import { webpackOverride } from '../webpackOverride';
import { existsSync } from 'node:fs';
import fs from "fs/promises";
import { Readable } from "stream";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { google } from "googleapis";
import { CompositionType } from "../protocol_berg/intro";

const CREDENTIALS_PATH = join(process.cwd(), "credentials.json");
const SPREADSHEET_ID = "1G6mHLw9Y8h8pN4g-b0VNm1djx7eJLcMpXZtZB4JSm9E";
const SHEET_NAME = "Sessions";
const SPEAKER_SHEET = "Speakers";
const ASSET_FOLDER = join(process.cwd(), "output_assets");

const DEFAULT_DRIVE_FOLDER_ID = "1K0gwm3j6-aHbR3YmLfZeD_KamxJrwibZ";

const getGoogleAuth = async () => {
  const auth = new google.auth.GoogleAuth({
    keyFile: CREDENTIALS_PATH,
    scopes: [
      "https://www.googleapis.com/auth/spreadsheets.readonly",
      "https://www.googleapis.com/auth/drive.file",
    ],
  });
  return auth.getClient();
};

const getSheetData = async (authClient: any) => {
  const sheets = google.sheets({ version: "v4", auth: authClient });
  try {
    console.log(`Fetching data from sheet: ${SHEET_NAME}`);
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `${SHEET_NAME}!A:P`, // Adjust range if necessary
    });

    const allRows = response.data.values;
    if (!allRows || allRows.length < 3) { // Assuming headers are on row 2, data starts row 3
      console.error(
        "No sufficient data found in the sheet (expected headers on row 2, data from row 3).",
      );
      process.exit(1);
    }

    const headers = allRows[1].map((header) => String(header || "").trim());
    const dataRows = allRows.slice(2);

    const data = dataRows
      .map((row, rowIndex) => {
        const rowData: any = {};
        if (row[0] === undefined || String(row[0]).trim() === "") {
          return null;
        }
        headers.forEach((header, index) => {
          rowData[header] =
            row[index] !== undefined ? String(row[index]).trim() : "";
        });
        return rowData;
      })
      .filter(Boolean);

    console.log(`Successfully fetched and processed ${data.length} sessions.`);
    return data;
  } catch (err) {
    console.error("Error fetching or parsing sheet data:", err);
    process.exit(1);
  }
};

const getSpeakerData = async (authClient: any) => {
  const sheets = google.sheets({ version: "v4", auth: authClient });
  try {
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `${SPEAKER_SHEET}!A:D`, // Adjust range if necessary
    });

    const allRows = response.data.values;
    if (!allRows || allRows.length < 3) {
      console.error(
        "No sufficient data found in the sheet (expected headers on row 2, data from row 3).",
      );
      process.exit(1);
    }

    const headers = allRows[1].map((header) => String(header || "").trim());
    const dataRows = allRows.slice(2);

    const data = dataRows
      .map((row, rowIndex) => {
        const rowData: any = {};
        if (row[0] === undefined || String(row[0]).trim() === "") {
          return null;
        }
        headers.forEach((header, index) => {
          rowData[header] =
            row[index] !== undefined ? String(row[index]).trim() : "";
        });
        return rowData;
      })
      .filter(Boolean);

    console.log(`Successfully fetched and processed ${data.length} Speakers.`);
    return data;
  } catch (err) {
    console.error("Error fetching or parsing sheet data:", err);
    process.exit(1);
  }
};

const uploadToDrive = async (
  authClient: any,
  filePath: string,
  fileName: string,
  folderId: string,
) => {
  const drive = google.drive({ version: "v3", auth: authClient });
  const fileMetadata = {
    name: fileName,
    parents: [folderId],
  };
  const media = {
    body: Readable.from(await fs.readFile(filePath)), // Ensure file is read as a stream
  };

  try {
    console.log(`Uploading "${fileName}" to Drive Folder ID: ${folderId}...`);
    const file = await drive.files.create({
      requestBody: fileMetadata,
      media: media,
      fields: "id, name, parents",
      supportsAllDrives: true, // Important if using Shared Drives
    });
    console.log(
      `Successfully uploaded "${file.data.name}" (ID: ${file.data.id}) to folder ${folderId}.`,
    );
    return file.data;
  } catch (err) {
    console.error(`Error uploading "${fileName}" to Drive (Folder ID: ${folderId}):`, err);
    process.exit(1);
  }
};

async function processSessions() {
  console.log("Starting Remotion render and upload process...");
  await fs.mkdir(ASSET_FOLDER, { recursive: true });

  let auth;
  try {
    auth = await getGoogleAuth();
  } catch (e) {
    console.error("Google Authentication failed:", e);
    process.exit(1);
  }

  const [sessions, speakerData] = await Promise.all([
    getSheetData(auth),
    getSpeakerData(auth),
  ]);
  if (!sessions || sessions.length === 0) {
    console.log("No sessions to process.");
    return;
  }

  const speakerPhotoMap = new Map();
  for (const speaker of speakerData) {
    const name = speaker["Name of the speaker (required)"];
    const photo = speaker["Custom Avatar Url (optional)"];
    if (name && photo) {
      // MODIFIED: Normalize by trimming, collapsing internal whitespace, and converting to lower case for robust matching.
      const normalizedName = name.trim().replace(/\s+/g, " ").toLowerCase();
      speakerPhotoMap.set(normalizedName, photo.trim());
    }
  }
  console.log(`Created a lookup map with ${speakerPhotoMap.size} speaker photos.`);

  console.log("Bundling Remotion project...");
  const serveUrl = await bundle({
    entryPoint: join(process.cwd(), "src", "index.ts"),
    webpackOverride: (config) => webpackOverride(config),
  });
  console.log("Remotion project bundled.");

  for (const session of sessions) {
    const sessionTitle = session["Title of the session (required)"];
    const sessionId =
      (sessionTitle || `session-${Date.now()}`) // Fallback if title is missing for ID
        .toLowerCase()
        .replace(/\s+/g, "-")
        .replace(/[^a-z0-9-]/g, "");

    console.log(`\nProcessing session: "${sessionTitle || 'Untitled Session'}" (ID: ${sessionId})`);

    if (!sessionTitle) {
      console.warn(`Skipping session (ID: ${sessionId}) due to missing title. Cannot render or upload.`);
      continue;
    }

    // Determine targetFolderId
    let determinedFolderId = DEFAULT_DRIVE_FOLDER_ID;

    let startTimestamp = 0;

    const speakers = [];
    for (let i = 1; i <= 6; i++) {
      const speakerName = session[`Speaker ${i}`];
      if (speakerName && String(speakerName).trim() !== "") {
        const name = String(speakerName).trim();

        const normalizedName = name.replace(/\s+/g, " ").toLowerCase();
        const photoUrl = speakerPhotoMap.get(normalizedName);
        console.log(`- Speaker: "${name}", Normalized: "${normalizedName}", Found Photo: ${!!photoUrl}`);

        speakers.push({
          id: name
            .toLowerCase()
            .replace(/\s+/g, "-")
            .replace(/[^a-z0-9-]/g, ""),
          name: name,
          ...(photoUrl && { photo: photoUrl }),
        });
      }
    }

    const inputProps: CompositionType = {
      id: sessionId,
      name: sessionTitle,
      start: startTimestamp,
      speakers: speakers,
    };

    console.log("Render Input Props for session:", sessionId, JSON.stringify(inputProps, null, 2));

    const outputFileName = `${sessionId}.mp4`;
    const outputFilePath = join(ASSET_FOLDER, outputFileName);

    if (existsSync(outputFilePath)) {
      console.log(`${outputFilePath} already exist`);
      continue;
    }

    try {
      console.log(`Rendering Animation: ${outputFileName}`);

      const composition = await selectComposition({
        serveUrl,
        id: 'Protocol-Berg',
        inputProps,
        timeoutInMilliseconds: 1000000,
      });

      await renderMedia({
        composition,
        serveUrl,
        outputLocation: outputFilePath,
        inputProps,
        codec: "h264",
        timeoutInMilliseconds: 1000000,
      });
      console.log(`Successfully rendered: ${outputFilePath}`);

      await uploadToDrive(auth, outputFilePath, outputFileName, determinedFolderId);

    } catch (renderOrUploadError) {
      console.error(`Error during rendering for session "${sessionTitle}" (ID: ${sessionId}):`, renderOrUploadError);
    }
  }
  console.log("\nAll sessions processed.");
}

processSessions()
  .then(() => {
    console.log("Script finished successfully.");
    process.exit(0);
  })
  .catch((err) => {
    console.error("\nAn unhandled error occurred in the main process:", err);
    process.exit(1);
  });
