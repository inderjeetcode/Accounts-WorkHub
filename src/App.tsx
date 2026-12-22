import { useEffect, useState } from 'react';
import { CalendarView } from './components/CalendarView';
import { DashboardView } from './components/DashboardView';
import { DeadlineExtensionsView } from './components/DeadlineExtensionsView';
import { EmployeeModal } from './components/EmployeeModal';
import { EmployeesView } from './components/EmployeesView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HelpCenterView } from './components/HelpCenterView';
import { KanbanView } from './components/KanbanView';
import { Layout, type NavPageId } from './components/Layout';
import { LoginScreen } from './components/LoginScreen';
import { NotificationsView } from './components/NotificationsView';
import { PerformanceMisView } from './components/PerformanceMisView';
import { RecurringTasksView } from './components/RecurringTasksView';
import { ReportsView } from './components/ReportsView';
import { ResponsibilitiesView } from './components/ResponsibilitiesView';
import { ResponsibilityComplianceView } from './components/ResponsibilityComplianceView';
import { SettingsView } from './components/SettingsView';
import { TaskDetailDrawer } from './components/TaskDetailDrawer';
import { TaskModal } from './components/TaskModal';
import { TasksView } from './components/TasksView';
import { AuthProvider, useAuth } from './context/AuthContext';
import type { TaskView, UserProfile } from './types/workhub';

function WorkHubApp() {
  const { user, loading } = useAuth();
  const [activePage, setActivePage] = useState<NavPageId>('dashboard');
  const [globalSearch, setGlobalSearch] = useState('');
  const [refreshSignal, setRefreshSignal] = useState(0);

  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskView | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [employeeModalOpen, setEmployeeModalOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<UserProfile | null>(null);

  // Reset to dashboard if role doesn't allow current page
  useEffect(() => {
    if (!user) return;
    if (
      user.role !== 'MANAGER' &&
      [
        'team_tasks',
        'employees',
        'reports',
        'deadline_extensions',
        'responsibility_reviews',
        'responsibility_approvals',
      ].includes(activePage)
    ) {
      setActivePage('dashboard');
    }
  }, [user, activePage]);

  const bumpRefresh = () => setRefreshSignal((n) => n + 1);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF9FF] dark:bg-[#11101C]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#6652ED] animate-pulse" />
          <div className="text-xs font-medium text-[#85839A]">Loading Accounts WorkHub...</div>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  return (
    <>
      <Layout
        activePage={activePage}
        onNavigate={setActivePage}
        globalSearch={globalSearch}
        onGlobalSearchChange={setGlobalSearch}
        onOpenAddTask={() => {
          setEditingTask(null);
          setTaskModalOpen(true);
        }}
        onOpenAddMember={() => {
          setEditingEmployee(null);
          setEmployeeModalOpen(true);
        }}
        onOpenTaskFromNotif={(taskId) => setSelectedTaskId(taskId)}
      >
        {activePage === 'dashboard' && (
          <DashboardView
            refreshSignal={refreshSignal}
            onNavigate={setActivePage}
            onOpenAddTask={() => {
              setEditingTask(null);
              setTaskModalOpen(true);
            }}
            onOpenAddMember={() => {
              setEditingEmployee(null);
              setEmployeeModalOpen(true);
            }}
            onOpenTask={(id) => setSelectedTaskId(id)}
          />
        )}

        {(activePage === 'my_tasks' || activePage === 'team_tasks') && (
          <TasksView
            mode={activePage === 'team_tasks' && user.role === 'MANAGER' ? 'team_tasks' : 'my_tasks'}
            globalSearch={globalSearch}
            refreshSignal={refreshSignal}
            onOpenAddTask={() => {
              setEditingTask(null);
              setTaskModalOpen(true);
            }}
            onOpenTask={(id) => setSelectedTaskId(id)}
            onMutated={bumpRefresh}
          />
        )}

        {activePage === 'kanban' && (
          <KanbanView
            globalSearch={globalSearch}
            refreshSignal={refreshSignal}
            onOpenAddTask={() => {
              setEditingTask(null);
              setTaskModalOpen(true);
            }}
            onOpenTask={(id) => setSelectedTaskId(id)}
            onMutated={bumpRefresh}
          />
        )}

        {activePage === 'calendar' && (
          <CalendarView
            globalSearch={globalSearch}
            refreshSignal={refreshSignal}
            onOpenTask={(id) => setSelectedTaskId(id)}
          />
        )}

        {activePage === 'recurring' && (
          <RecurringTasksView refreshSignal={refreshSignal} onMutated={bumpRefresh} />
        )}

        {activePage === 'deadline_extensions' && user.role === 'MANAGER' && (
          <DeadlineExtensionsView
            refreshSignal={refreshSignal}
            onOpenTask={(id) => setSelectedTaskId(id)}
            onMutated={bumpRefresh}
          />
        )}

        {(activePage === 'responsibilities' ||
          activePage === 'responsibility_history' ||
          (user.role === 'MANAGER' &&
            (activePage === 'responsibility_reviews' ||
              activePage === 'responsibility_approvals'))) && (
          <ResponsibilitiesView
            mode={
              activePage === 'responsibility_reviews'
                ? 'reviews'
                : activePage === 'responsibility_approvals'
                  ? 'approvals'
                  : activePage === 'responsibility_history'
                    ? 'history'
                    : 'main'
            }
            refreshSignal={refreshSignal}
            onMutated={bumpRefresh}
          />
        )}

        {activePage === 'responsibility_compliance' && (
          <ResponsibilityComplianceView refreshSignal={refreshSignal} />
        )}

        {activePage === 'employees' && user.role === 'MANAGER' && (
          <EmployeesView
            refreshSignal={refreshSignal}
            onOpenAddMember={() => {
              setEditingEmployee(null);
              setEmployeeModalOpen(true);
            }}
            onEditEmployee={(emp) => {
              setEditingEmployee(emp);
              setEmployeeModalOpen(true);
            }}
            onOpenTask={(id) => setSelectedTaskId(id)}
            onMutated={bumpRefresh}
          />
        )}

        {activePage === 'mis' && (
          <PerformanceMisView
            refreshSignal={refreshSignal}
            onOpenTask={(id) => setSelectedTaskId(id)}
          />
        )}

        {activePage === 'reports' && user.role === 'MANAGER' && <ReportsView />}

        {activePage === 'notifications' && (
          <NotificationsView onOpenTask={(id) => setSelectedTaskId(id)} />
        )}

        {activePage === 'settings' && <SettingsView />}

        {activePage === 'help' && <HelpCenterView />}
      </Layout>

      <TaskModal
        open={taskModalOpen}
        editingTask={editingTask}
        onClose={() => {
          setTaskModalOpen(false);
          setEditingTask(null);
        }}
        onSaved={bumpRefresh}
      />

      <EmployeeModal
        open={employeeModalOpen}
        editingEmployee={editingEmployee}
        onClose={() => {
          setEmployeeModalOpen(false);
          setEditingEmployee(null);
        }}
        onSaved={bumpRefresh}
      />

      <TaskDetailDrawer
        taskId={selectedTaskId}
        onClose={() => setSelectedTaskId(null)}
        onEdit={(task) => {
          setSelectedTaskId(null);
          setEditingTask(task);
          setTaskModalOpen(true);
        }}
        onMutated={bumpRefresh}
      />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <WorkHubApp />
      </AuthProvider>
    </ErrorBoundary>
  );
}
