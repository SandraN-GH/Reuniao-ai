import { useCallback, useState } from 'react';
import { AppShell } from './components/layout/AppShell';
import { ActionPlanView } from './components/views/ActionPlanView';
import { AgendaView } from './components/views/AgendaView';
import { AiChatView } from './components/views/AiChatView';
import { DashboardView } from './components/views/DashboardView';
import { HistoryView } from './components/views/HistoryView';
import { NewMeetingView } from './components/views/NewMeetingView';
import { SettingsView } from './components/views/SettingsView';
import type { AppSection } from './models';

export default function App() {
  const [activeSection, setActiveSection] = useState<AppSection>('dashboard');
  const [focusedHistoryMeetingId, setFocusedHistoryMeetingId] = useState<
    string | null
  >(null);
  const [focusedHistorySegmentId, setFocusedHistorySegmentId] = useState<
    string | null
  >(null);
  const [focusedChatMeetingId, setFocusedChatMeetingId] = useState<string | null>(
    null
  );

  const handleOpenMeetingHistory = useCallback(
    (meetingId: string, segmentId?: string) => {
      setFocusedHistoryMeetingId(meetingId);
      setFocusedHistorySegmentId(segmentId ?? null);
      setActiveSection('history');
    },
    []
  );

  const handleOpenAiChatForMeeting = useCallback((meetingId: string) => {
    setFocusedChatMeetingId(meetingId);
    setActiveSection('ai-chat');
  }, []);

  const clearHistoryFocus = useCallback(() => {
    setFocusedHistoryMeetingId(null);
  }, []);

  const clearHistorySegmentFocus = useCallback(() => {
    setFocusedHistorySegmentId(null);
  }, []);

  const clearChatFocus = useCallback(() => {
    setFocusedChatMeetingId(null);
  }, []);

  return (
    <AppShell activeSection={activeSection} onSelectSection={setActiveSection}>
      {activeSection === 'dashboard' && (
        <DashboardView
          onNavigate={setActiveSection}
          onOpenMeetingHistory={handleOpenMeetingHistory}
        />
      )}

      {activeSection === 'new-meeting' && (
        <NewMeetingView onMeetingCompletedOrSaved={handleOpenMeetingHistory} />
      )}

      {activeSection === 'history' && (
        <HistoryView
          initialMeetingId={focusedHistoryMeetingId}
          initialSegmentId={focusedHistorySegmentId}
          onClearInitialMeetingId={clearHistoryFocus}
          onClearInitialSegmentId={clearHistorySegmentFocus}
          onNavigate={setActiveSection}
          onOpenAiChatForMeeting={handleOpenAiChatForMeeting}
        />
      )}

      {activeSection === 'action-plan' && (
        <ActionPlanView
          onNavigate={setActiveSection}
          onOpenMeetingHistory={handleOpenMeetingHistory}
        />
      )}

      {activeSection === 'agenda' && (
        <AgendaView onOpenMeetingHistory={handleOpenMeetingHistory} />
      )}

      {activeSection === 'ai-chat' && (
        <AiChatView
          initialMeetingId={focusedChatMeetingId}
          onClearInitialMeetingId={clearChatFocus}
          onNavigate={setActiveSection}
          onOpenMeetingSegment={handleOpenMeetingHistory}
        />
      )}

      {activeSection === 'settings' && <SettingsView />}
    </AppShell>
  );
}
