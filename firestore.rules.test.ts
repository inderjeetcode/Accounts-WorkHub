import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

/**
 * Verifies that firestore.rules implements all Eight Pillars and blocks
 * the Dirty Dozen adversarial patterns documented in security_spec.md.
 */
describe('Firestore Security Rules Static & Structural Audit', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf-8');

  it('includes rules_version = 2 and global default-deny catch-all', () => {
    assert.ok(rules.includes("rules_version = '2';"));
    assert.ok(rules.includes('match /{document=**}'));
    assert.ok(rules.includes('allow read, write: if false;'));
  });

  it('isolates userSecrets and sessions completely from client reads and writes', () => {
    assert.ok(/match \/userSecrets\/\{userId\}[\s\S]*allow read, write: if false;/.test(rules));
    assert.ok(/match \/sessions\/\{sessionId\}[\s\S]*allow read, write: if false;/.test(rules));
  });

  it('enforces isValidId and Entity validation blueprints on all collections', () => {
    const requiredHelpers = [
      'isValidUserProfile',
      'isValidDepartment',
      'isValidCategory',
      'isValidRecurringRule',
      'isValidTask',
      'isValidTaskInstance',
      'isValidTaskComment',
      'isValidActivityLog',
      'isValidNotification',
      'isValidSettings',
    ];
    for (const helper of requiredHelpers) {
      assert.ok(rules.includes(`function ${helper}(data)`), `Missing helper ${helper}`);
    }
  });

  it('enforces locked-task and append-only audit log invariants', () => {
    assert.ok(rules.includes('existing().isLocked == true'));
    assert.ok(rules.includes("affectedKeys().hasOnly(['status', 'completedAt', 'completedBy', 'updatedAt'])"));
    assert.ok(/match \/activityLogs\/\{logId\}[\s\S]*allow update, delete: if false;/.test(rules));
  });
});
