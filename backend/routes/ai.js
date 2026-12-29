import {
  AnalysisTimeout,
  ProviderUnavailable,
  createAnalysisRequests
} from '../services/analysisRequests.js';
import { sourceOrigin } from '../services/sourceOrigin.js';
import express from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';

import authenticateToken from '../middleware/auth.js';
import {
  contractAnalysisPrompt,
  contractSynthesisPrompt
} from '../config/prompts.js';
import ScanResult from '../models/ScanResult.js';

import {
  checkCoverage,
  inspectAnalysis,
  mergeFindings,
  RISK_LEVELS
} from '../services/analysisValidation.js';

const router = express.Router();

const MAX_CONTRACT_CHARS = 200000;
const CHUNK_SIZE = 12000;
const CHUNK_OVERLAP = 500;

const analysisResponseSchema = {
  type: 'object',
  properties: {
    overallRiskLevel: {
      type: 'string',
      enum: RISK_LEVELS
    },
    darkPatternsFound: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: {
            type: 'string'
          },
          explanation: {
            type: 'string'
          },
          severity: {
            type: 'string',
            enum: RISK_LEVELS
          },
          evidence: {
            type: 'string'
          }
        },
        required: [
          'category',
          'explanation',
          'severity',
          'evidence'
        ]
      }
    },
    aiSummary: {
      type: 'string'
    }
  },
  required: [
    'overallRiskLevel',
    'darkPatternsFound',
    'aiSummary'
  ]
};

const splitContractIntoChunks = (text) => {
  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + CHUNK_SIZE, text.length);

    // Prefer breaking at a newline so clauses are less likely
    // to be cut in half.
    if (end < text.length) {
      const lastNewline = text.lastIndexOf('\n', end);

      if (lastNewline > start + CHUNK_SIZE * 0.6) {
        end = lastNewline;
      }
    }

    const chunk = text.slice(start, end).trim();

    if (chunk) {
      chunks.push(chunk);
    }

    if (end >= text.length) {
      break;
    }

    start = Math.max(
      end - CHUNK_OVERLAP,
      start + 1
    );
  }

  return chunks;
};

const normalizeContractText = (text) => {
  return text
    .replace(/\0/g, '')
    .replace(/\r\n?/g, '\n')
    .trim();
};

const createAnalysisModel = () => {
  const genAI = new GoogleGenerativeAI(
    process.env.GEMINI_API_KEY
  );

  return genAI.getGenerativeModel({
    model: 'gemini-3.5-flash-lite',
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: analysisResponseSchema
    }
  });
};

class IncompleteAnalysisError extends Error {}

const generateVerifiedAnalysis = async (
  requests,
  initialPrompt,
  referenceText,
  synthesis
) => {
  let prompt = initialPrompt;
  let required = synthesis?.findings ?? new Map();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await requests.generate(prompt, attempt > 0);
    const raw = result.response.text();
    let analysis;
    try {
      analysis = JSON.parse(raw);
    } catch {
      // A malformed response gets the same single correction as bad evidence.
      analysis = null;
    }

    const { verified, issue } = inspectAnalysis(analysis, referenceText);
    let problem = issue || checkCoverage(verified, required, Boolean(synthesis));

    if (!problem && attempt > 0 && !verified.size) {
      problem = 'An empty correction cannot establish a clean result.';
    }
    if (!problem && synthesis &&
        RISK_LEVELS.indexOf(analysis.overallRiskLevel) < synthesis.minimumRisk) {
      problem = 'Overall risk cannot be lower than the highest section risk.';
    }
    if (!problem) {
      return {
        overallRiskLevel: analysis.overallRiskLevel,
        aiSummary: analysis.aiSummary,
        darkPatternsFound: [...verified.values()]
      };
    }

    if (attempt === 1) throw new IncompleteAnalysisError(problem);

    // A correction must preserve good findings from a partially invalid chunk.
    // For synthesis the verified sections remain the only source of truth.
    if (!synthesis) required = verified;
    prompt = `${initialPrompt}

EVIDENCE CORRECTION REQUIRED:
${problem}
Return the complete JSON object again. Use exact quotations and preserve
the verified findings. Do not infer safety from a failed verification.
${synthesis ? '' : 'Verified findings to retain: ' + JSON.stringify([...required.values()])}`;
  }
};

const analyzeContractChunk = (requests, chunk, chunkIndex, totalChunks) => {
  const prompt = `${contractAnalysisPrompt}

This is section ${chunkIndex + 1} of ${totalChunks} of the contract.
Analyze only this section. Do not assume facts from other sections.

${chunk}`;

  return generateVerifiedAnalysis(requests, prompt, chunk);
};

const synthesizeChunkAnalyses = (requests, chunkAnalyses, originalText) => {
  const findings = mergeFindings(
    chunkAnalyses.flatMap((section) => section.darkPatternsFound)
  );
  const minimumRisk = Math.max(
    ...chunkAnalyses.map((section) => RISK_LEVELS.indexOf(section.overallRiskLevel))
  );
  const notes = {
    summaries: chunkAnalyses.map((section) => section.aiSummary),
    minimumRiskLevel: RISK_LEVELS[minimumRisk],
    findings: [...findings.values()]
  };

  return generateVerifiedAnalysis(
    requests,
    contractSynthesisPrompt + JSON.stringify(notes),
    originalText,
    { findings, minimumRisk }
  );
};

router.post(
  '/analyze',
  authenticateToken,
  async (req, res) => {
    try {
      const { contractText, sourceUrl } = req.body;

      if (typeof contractText !== 'string') {
        return res.status(400).json({
          error: 'Contract text must be a string.'
        });
      }

      if (contractText.trim().length === 0) {
        return res.status(400).json({
          error: 'Contract text cannot be empty.'
        });
      }

      const normalizedContractText =
        normalizeContractText(contractText);

      if (normalizedContractText.length === 0) {
        return res.status(400).json({
          error: 'Contract text cannot be empty.'
        });
      }

      if (
        normalizedContractText.length >
        MAX_CONTRACT_CHARS
      ) {
        return res.status(413).json({
          error:
            `Contract text exceeds the ` +
            `${MAX_CONTRACT_CHARS.toLocaleString('en-US')} ` +
            `character limit.`
        });
      }

      if (
        sourceUrl !== undefined &&
        typeof sourceUrl !== 'string'
      ) {
        return res.status(400).json({
          error: 'Source URL must be a string.'
        });
      }

      const normalizedSourceUrl = sourceOrigin(sourceUrl);
      if (sourceUrl?.trim() && !normalizedSourceUrl) {
        return res.status(400).json({ error: 'Invalid source URL.' });
      }

      const contractChunks = splitContractIntoChunks(
        normalizedContractText
      );

      const requests = createAnalysisRequests(createAnalysisModel());

      const chunkAnalyses = [];

      for (
        let i = 0;
        i < contractChunks.length;
        i += 1
      ) {
        const chunkAnalysis =
          await analyzeContractChunk(
            requests,
            contractChunks[i],
            i,
            contractChunks.length
          );

        chunkAnalyses.push(chunkAnalysis);
      }

      const { darkPatternsFound, aiSummary, overallRiskLevel } =
        await synthesizeChunkAnalyses(
          requests,
          chunkAnalyses,
          normalizedContractText
        );

      requests.remainingTime();
      const scanResult = new ScanResult({
        userId: req.user.userId,
        sourceUrl: normalizedSourceUrl,
        darkPatternsFound,
        overallRiskLevel,
        aiSummary
      });

      await scanResult.save();

      res.status(200).json({
        success: true,
        analysis: {
          darkPatternsFound,
          aiSummary,
          overallRiskLevel
        },
        scanId: scanResult._id
      });
    } catch (error) {
      if (error instanceof AnalysisTimeout) {
        return res.status(504).json({
          code: 'ANALYSIS_TIMEOUT',
          error: 'Analysis timed out. No scan was saved. Try a shorter excerpt.'
        });
      }
      if (error instanceof ProviderUnavailable) {
        return res.status(503).json({
          code: 'ANALYSIS_UNAVAILABLE',
          error: 'Analysis could not finish within the retry limit. No scan was saved. Try again later.'
        });
      }
      if (error instanceof IncompleteAnalysisError) {
        return res.status(502).json({
          code: 'ANALYSIS_INCOMPLETE',
          error: 'Analysis incomplete. We could not verify the findings. No scan was saved. Please try again.'
        });
      }

      // Provider and validation errors can include submitted text.
      console.error('AI analysis failed', error?.name, error?.status);

      res.status(500).json({
        error: 'Failed to analyze the contract.'
      });
    }
  }
);

export default router;