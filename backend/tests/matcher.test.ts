/**
 * Unit Tests for the Deterministic Candidate-Job Matching Engine (`matcher.service.ts`).
 * Verifies 70% skill recall, 15% CGPA weight (non-blocking gate), 15% proportional
 * experience, alias normalization, NaN/negative edge cases, and `prepareStudentMatcher` parity.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPLY_THRESHOLD,
  calculateMatchScore,
  calculateMatchScoreFromPrepared,
  prepareStudentMatcher,
} from '../src/services/matcher.service.js';

describe('Candidate-Job Deterministic Matcher', () => {
  it('exposes APPLY_THRESHOLD as 50', () => {
    assert.equal(APPLY_THRESHOLD, 50);
  });

  it('awards full skill points when job specifies no required skills', () => {
    const score = calculateMatchScore(
      { parsedSkills: ['react', 'node.js'], cgpa: 8.5, experienceYears: 2 },
      { requiredSkills: [], minCgpa: 8.0, minExperience: 1 }
    );
    assert.equal(score, 100);
  });

  it('awards 0 skill points when candidate has no skills, keeping CGPA + experience', () => {
    const score = calculateMatchScore(
      { parsedSkills: [], cgpa: 9.0, experienceYears: 2 },
      { requiredSkills: ['react', 'node.js'], minCgpa: 8.0, minExperience: 1 }
    );
    assert.equal(score, 30);
  });

  it('normalizes shorthand skill aliases and mixed casing', () => {
    const score = calculateMatchScore(
      { parsedSkills: [' DSA ', 'K8s', 'Postgres', 'TS'], cgpa: 8.0, experienceYears: 1 },
      {
        requiredSkills: ['data structures and algorithms', 'kubernetes', 'postgresql', 'TypeScript'],
        minCgpa: 8.0,
        minExperience: 1,
      }
    );
    assert.equal(score, 100);
  });

  it('treats CGPA as a weighted 15% component rather than a hard gate', () => {
    const score = calculateMatchScore(
      { parsedSkills: ['react', 'node.js'], cgpa: 6.5, experienceYears: 2 },
      { requiredSkills: ['react', 'node.js'], minCgpa: 8.0, minExperience: 1 }
    );
    assert.equal(score, 85);
    assert.ok(score >= APPLY_THRESHOLD);
  });

  it('scales experience proportionally and rounds final score cleanly', () => {
    const score = calculateMatchScore(
      { parsedSkills: ['react', 'node.js'], cgpa: 8.0, experienceYears: 1 },
      { requiredSkills: ['react', 'node.js'], minCgpa: 8.0, minExperience: 2 }
    );
    assert.equal(score, 93); // 70 + 15 + 7.5 = 92.5 -> 93
  });

  it('handles negative or NaN experience safely without dipping below 0', () => {
    const score = calculateMatchScore(
      { parsedSkills: [], cgpa: Number.NaN, experienceYears: -3 },
      { requiredSkills: ['react'], minCgpa: 8.0, minExperience: 2 }
    );
    assert.equal(score, 0);
  });

  it('matches prepareStudentMatcher output identically to calculateMatchScore', () => {
    const student = { parsedSkills: ['js', 'ReactJS', 'postgres'], cgpa: 7.5, experienceYears: 0.5 };
    const job = { requiredSkills: ['javascript', 'react', 'node.js'], minCgpa: 7.0, minExperience: 1 };
    const prepared = prepareStudentMatcher(student);

    assert.equal(
      calculateMatchScoreFromPrepared(prepared, job),
      calculateMatchScore(student, job)
    );
  });

  it('counts each canonical skill once and accepts a score exactly at the threshold', () => {
    const student = { parsedSkills: ['JS', 'javascript', ' '], cgpa: 8, experienceYears: 0 };
    const job = { requiredSkills: ['JS', 'javascript', 'SQL', ''], minCgpa: 8, minExperience: 1 };
    assert.equal(calculateMatchScore(student, job), 50);
    assert.equal(calculateMatchScoreFromPrepared(prepareStudentMatcher(student), job), 50);
  });
});
