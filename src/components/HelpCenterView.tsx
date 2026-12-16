import React from 'react';
import { BarChart3, Calendar, Lock, Repeat, ShieldCheck } from 'lucide-react';

export const HelpCenterView: React.FC = () => {
  const sections = [
    {
      icon: <Repeat className="w-5 h-5 text-[#6652ED]" />,
      title: 'Shift-Based Recurring Carry-Forward Engine',
      body: 'Pending recurring tasks (Daily, Weekly, Monthly, or Custom) never create duplicate copies while incomplete. At midnight IST (Asia/Kolkata), an unfinished task shifts its due date forward while keeping its original scheduled date in history. Once completed, the next valid occurrence is scheduled automatically.',
    },
    {
      icon: <Lock className="w-5 h-5 text-amber-600" />,
      title: 'Locked Manager Tasks',
      body: 'When a Manager locks a task, employees cannot delete it or alter its recurrence, due date, assignee, priority, or instructions. Employees can start work, mark the task Completed, and post work updates or delay explanations.',
    },
    {
      icon: <BarChart3 className="w-5 h-5 text-emerald-600" />,
      title: 'Performance MIS Formulas',
      body: 'Completion Rate = Completed Instances / Total Eligible Instances × 100. On-Time SLA = Tasks completed on or before their original scheduled due date / Completed Tasks × 100. Shifted tasks are counted once per scheduled instance.',
    },
    {
      icon: <Calendar className="w-5 h-5 text-blue-600" />,
      title: 'One-Time & Personal Tasks',
      body: 'One-time tasks keep their original due date and become Overdue if incomplete after that date. Team Members can also add personal one-time tasks; these appear in their own dashboard and are visible to their Manager.',
    },
    {
      icon: <ShieldCheck className="w-5 h-5 text-[#6652ED]" />,
      title: 'Security & Role Permissions',
      body: 'Accounts are provisioned solely by the Manager—public registration is disabled. All actions are verified server-side, passwords are hashed with bcrypt, and audit logs track every change.',
    },
  ];

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h1 className="font-display text-2xl font-bold">Help Center</h1>
        <p className="text-xs text-[#85839A] dark:text-[#A3A0BC] mt-0.5">
          Operational reference for Accounts WorkHub workflows, permissions, and MIS rules.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {sections.map((s) => (
          <div
            key={s.title}
            className="bg-white dark:bg-[#1C1A2E] border border-[#EAE7F7] dark:border-[#2E2B48] rounded-2xl p-5 space-y-2.5"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#F5F2FF] dark:bg-[#26233D] flex items-center justify-center">
                {s.icon}
              </div>
              <h2 className="font-display text-sm font-bold">{s.title}</h2>
            </div>
            <p className="text-xs text-[#54526D] dark:text-[#B3B0CA] leading-relaxed">{s.body}</p>
          </div>
        ))}
      </div>
    </div>
  );
};
