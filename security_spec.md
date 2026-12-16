# Accounts WorkHub — Security Specification & Threat Model

## 1. Data Invariants
1. **Identity & Secret Isolation**: User profiles (`users/{userId}`) never store `passwordHash`. Password hashes reside solely in `userSecrets/{userId}` with zero client read/write access.
2. **Manager-Only Account Provisioning**: Only verified Managers can create, edit, deactivate, or reset credentials for employee accounts (`role: 'TEAM_MEMBER'`). Self-assigned role escalation is blocked in both Firestore rules and Express endpoints.
3. **Task Ownership & Locked Recurrence Integrity**:
   - Employees (`TEAM_MEMBER`) may read/list only tasks assigned to them (`assignedTo == uid`) or created by them (`createdBy == uid`).
   - Employees may only create personal one-time tasks assigned to themselves (`assignedTo == uid`, `createdBy == uid`, `isRecurring == false`, `isLocked == false`).
   - When `isLocked == true`, employees can only transition `status` (`TO_DO` -> `IN_PROGRESS` -> `COMPLETED`), `completedAt`, `completedBy`, and `updatedAt`; they cannot edit `title`, `description`, `priority`, `dueDate`, `assignedTo`, `isLocked`, or `isRecurring`, nor delete the task.
4. **Append-Only Audit Logs**: `activityLogs` records are append-only (`allow update, delete: if false` for non-managers).
5. **Strict Payload Boundaries**: Every document ID matches `^[a-zA-Z0-9_\-]+$`, all strings enforce `.size()` upper bounds, and all writes enforce exact `keys().hasAll` / `keys().hasOnly` and `affectedKeys().hasOnly`.

## 2. The "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)
1. **Self-Privilege Escalation on Create**: Employee attempts to create `/users/emp1` with `role: "MANAGER"`.
2. **Privilege Escalation on Update**: Employee attempts to update `/users/emp1` changing `role` to `"MANAGER"`.
3. **Secret Exfiltration**: Employee attempts `get` or `list` on `/userSecrets/{userId}`.
4. **Cross-Employee Task Snooping**: Employee A attempts `get` or `list` on `/tasks` where `assignedTo == "empB"`.
5. **Locked Task Tampering**: Employee attempts to update `dueDate`, `priority`, or `isLocked: false` on a locked manager task.
6. **Locked Task Deletion**: Employee attempts `delete` on a locked recurring task.
7. **Shadow Field Injection**: Authenticated user creates a task with extra field `isApprovedOverride: true`.
8. **ID Poisoning**: Authenticated user attempts write to `/tasks/` with a 1500-character document ID or invalid characters `../../admin`.
9. **Spoofed Authorship**: Employee A creates a task with `createdBy: "manager1"` or comment with `userId: "empB"`.
10. **Audit Log Tampering**: Employee attempts `update` or `delete` on `/activityLogs/{logId}`.
11. **Unverified / Unauthenticated Read**: Unauthenticated request attempts `list` on `/tasks`, `/users`, or `/notifications`.
12. **Recurring Template Forgery**: Employee attempts to create or deactivate `/recurringRules/{ruleId}`.
