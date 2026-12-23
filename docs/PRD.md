# Product Requirements Document
# 01 Product Overview
- **Product Name:** Syncro
- **Tagline:** Organize your life across all your devices from one unified workspace.
- **Description:** Syncro is a cross-platform application (available natively on PC and mobile) designed to help users schedule events, track time-sensitive tasks, and capture future ideas. It consolidates productivity tools into a single, elegant interface to facilitate a more organized and pleasant life.
- **Platforms:** a Windows desktop app and an installable web app (PWA) for phones, both sharing the same account and data.

# 02 Problem
Users currently fragment their daily planning across multiple disconnected apps—using one tool for calendars, another for daily to-do lists, and yet another for project ideation. This creates friction, especially when switching between mobile devices and desktop computers.

# 03 Goal
Establish a seamless, cross-platform productivity ecosystem that allows users to manage their daily agendas, tasks, and calendar events from a single codebase application.

# 04 Target Users
- Professionals needing to track tight schedules and priority tasks across desktop and mobile.
- Students balancing assignment deadlines, class schedules, and personal projects.
- Individuals seeking a centralized system to organize their daily routines and future goals.

# 05 Core Features (Version 1)
- **Home:** The start screen, with a summary of every tab: today's agenda, the most urgent tasks, this month's balance and the next special days, each linking to its tab.
- **Calendar:** A centralized view to schedule, manage, and visualize upcoming events and appointments.
- **Agenda:** A dedicated daily and weekly breakdown of scheduled activities and time-blocks.
- **To-do Tasks:** A task tracking system supporting effort levels, priority tags, and due dates categorized by workspaces. Tasks can have notes (up to 10,000 characters) and one level of subtasks. A subtask is a normal task (due date and time, priority, effort, notes, reminders) shown indented under its main task when that task is expanded in the list; completing a task and completing its subtasks are independent.
- **Shared Workspaces:** The owner of a workspace can share it with up to 8 people, including themselves, through a code or link that expires after 7 days; the owner sees the current code next to the members until then. Its tasks, subtasks, notes and images then belong to all members, who can create, change and delete them, and changes appear on the other members' screens within about a second. Only the owner invites, removes members, renames the workspace and stops sharing, which makes it private again. Members see each other's names, never the email or photo. A task's time limit notifies every member by default, or only the people chosen in the task. The agenda is not shared.
- **Several Accounts:** Up to 4 accounts can stay signed in on a device, and the Profile and Settings switch between them without a password. Each keeps its own data and unsent changes. Only the open account receives notifications on that device.
- **Profile Tab:** A user management area for settings, workspace configuration, and theme preferences (Light/Dark mode).

# 06 Out of Scope (for now)
- Gym workout planning and exercise tracking.
- Complex third-party calendar integrations (if not supported natively by the initial database schema).
- Advanced team collaboration features: read-only roles, change history, presence, editing one note together letter by letter, transferring ownership and a shared agenda.

# 07 Success Metrics
- High percentage of daily active users utilizing both the mobile and PC versions.
- High task completion rate indicating effective organization.