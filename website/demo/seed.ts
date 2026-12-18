import type {
  Bootstrap,
  Project,
  WorkItem,
  Activity,
  ProjectCanvas,
  CanvasCollection,
} from '../../shared/types';
import type { AgentConnection, AgentEvent } from '../../shared/agent-activity';
export function createDemoState() {
  const now = new Date().toISOString();
  const date = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const user = {
    id: 'demo-you',
    workspaceId: 'demo',
    name: 'Alex Morgan',
    email: 'alex@example.test',
    color: '#b65b3e',
    role: 'admin' as const,
  };
  const users = [
    user,
    {
      ...user,
      id: 'demo-jamie',
      name: 'Jamie Park',
      email: 'jamie@example.test',
      color: '#718b65',
      role: 'member' as const,
    },
    {
      ...user,
      id: 'demo-sam',
      name: 'Sam Rivera',
      email: 'sam@example.test',
      color: '#8b7aaa',
      role: 'member' as const,
    },
  ];
  const project = (
    id: string,
    key: string,
    name: string,
    color: string,
    description: string,
    parentId: string | null = null,
  ): Project => ({
    id,
    key,
    name,
    color,
    description,
    parentId,
    workspaceId: 'demo',
    icon: 'folder',
    lifecycle: 'fixed',
    status: 'active',
    startDate: date(-7),
    dueDate: date(21),
    visibility: 'workspace',
    ownerId: user.id,
    creationActorId: user.id,
    createdAt: now,
  });
  const projects = [
    project(
      'studio',
      'STU',
      'Studio launch',
      '#c45532',
      'Launch a public demo and help visitors set up their first project.',
    ),
    project(
      'website',
      'WEB',
      'Website revamp',
      '#7799ad',
      'A home on the web that feels like us.',
      'studio',
    ),
    project(
      'platform',
      'PLT',
      'Developer experience',
      '#658b6b',
      'Less friction between an idea and a working product.',
    ),
    project('personal', 'ME', 'Personal', '#a394c4', 'Make room for the things outside of work.'),
  ];
  projects[3].visibility = 'private';
  projects[0].roadmap = {
    revision: 1,
    headline: 'From first visit to first project',
    reviewNote: 'The demo is ready for testing. We moved templates out of the first release.',
    reviewedAt: date(0),
    features: [
      {
        id: 'demo',
        title: 'An interactive website',
        area: 'Website',
        summary: 'Let visitors try the product before installing it.',
        horizon: 'current',
        status: 'In progress',
        targetDate: date(7),
        projectIds: ['website'],
        milestoneIds: ['milestone-2'],
        scope: 'Public demo and mobile layout.',
        rationale: 'A screenshot cannot show how a board feels.',
      },
      {
        id: 'guide',
        title: 'The first five minutes',
        area: 'Onboarding',
        summary: 'Guide a new team through its first project.',
        horizon: 'current',
        status: 'In review',
        targetDate: date(14),
        itemIds: ['task-4', 'task-8', 'task-9'],
        milestoneIds: ['milestone-1'],
        scope: 'First project and first task.',
        rationale: 'Make setup easy to finish in one sitting.',
      },
      {
        id: 'launch',
        title: 'Invite the first teams',
        area: 'Launch',
        summary: 'Watch three teams start a project without our help.',
        horizon: 'next',
        status: 'Scoped',
        targetDate: date(18),
        prerequisiteIds: ['demo', 'guide'],
        itemIds: ['task-5'],
        scope: 'Three pilot teams.',
        rationale: 'See where people get stuck.',
      },
      {
        id: 'templates',
        title: 'Project templates',
        area: 'Onboarding',
        summary: 'Start a project from a familiar checklist.',
        horizon: 'future',
        status: 'Exploring',
        targetDate: null,
        prerequisiteIds: ['launch'],
        itemIds: ['task-7'],
        scope: 'Launch and review checklists.',
        rationale: 'Base the first templates on real projects.',
      },
      {
        id: 'mobile',
        title: 'Native mobile apps',
        area: 'Experience',
        summary: 'Capture ideas away from a desk.',
        horizon: 'deferred',
        status: 'Not prioritized',
        targetDate: null,
        scope: 'iOS and Android.',
        rationale: 'Finish the mobile web experience first.',
      },
    ],
  };
  const entries: [
    string,
    string,
    WorkItem['status'],
    WorkItem['priority'],
    string,
    number,
    number,
  ][] = [
    ['studio', 'Find our visual direction', 'in_progress', 'high', 'design', -3, 2],
    ['studio', 'Build the sample workspace', 'in_progress', 'high', 'product', -1, 6],
    ['studio', 'Review the homepage copy', 'in_review', 'medium', 'writing', -4, 1],
    ['studio', 'Write the getting started guide', 'todo', 'medium', 'documentation', 3, 8],
    ['studio', 'Invite three pilot teams', 'todo', 'low', 'launch', 15, 18],
    ['studio', 'Choose a color palette', 'done', 'medium', 'design', -6, -2],
    ['studio', 'Explore project templates', 'backlog', 'low', 'ideas', 10, 15],
    ['studio', 'Check keyboard and screen reader flows', 'todo', 'high', 'accessibility', 4, 7],
    [
      'studio',
      'Review feedback from the first walkthrough',
      'in_review',
      'high',
      'research',
      -2,
      1,
    ],
    ['website', 'Build the interactive product demo', 'in_progress', 'high', 'frontend', -2, 3],
    ['website', 'Polish the small-screen experience', 'todo', 'medium', 'frontend', 4, 7],
    ['website', 'Document our open-source promise', 'done', 'medium', 'writing', -5, -1],
    ['platform', 'Speed up the pull request checks', 'in_progress', 'high', 'ci', -1, 4],
    ['platform', 'Connect our Gitea repository', 'todo', 'medium', 'integrations', 4, 7],
    ['platform', 'Try the CLI in our daily workflow', 'todo', 'medium', 'tooling', 2, 5],
    ['platform', 'Create a Raycast quick-capture shortcut', 'backlog', 'low', 'tooling', 8, 12],
    ['personal', 'Plan a weekend away', 'todo', 'low', 'life', 0, 7],
  ];
  const items: WorkItem[] = entries.map(
    ([projectId, title, status, priority, label, start, end], i) => ({
      id: `task-${i + 1}`,
      revision: 1,
      workspaceId: 'demo',
      identifier: `${projects.find((p) => p.id === projectId)!.key}-${i + 1}`,
      title,
      description: `${title}. Keep the scope small and make the next step clear.\n\n## A place to start\n\n- [ ] Explore the options\n- [ ] Share a first draft\n- [ ] Review together and refine\n\nThis is sample work in the interactive demo. You can edit it freely.`,
      projectId,
      parentId: null,
      type: i === 6 ? 'idea' : 'task',
      status,
      priority,
      assigneeId: users[i % 3].id,
      startDate: date(start),
      dueDate: date(end),
      followUpDate: null,
      recurrence: null,
      labels: [label],
      visibility: projectId === 'personal' ? 'private' : 'workspace',
      creatorId: user.id,
      creationActorId: user.id,
      createdAt: now,
      updatedAt: now,
      completedAt: status === 'done' ? now : null,
      position: i,
    }),
  );
  items.push(
    ...[
      'An idea for the next team retrospective',
      'Follow up on the launch checklist',
      'A someday project: a tiny reading app',
    ].map((title, i): WorkItem => ({
      ...items[0],
      id: `inbox-${i}`,
      identifier: `IN-${i + 1}`,
      title,
      projectId: null,
      parentId: null,
      status: i === 2 ? 'backlog' : 'todo',
      type: i === 1 ? 'followup' : i === 2 ? 'idea' : 'task',
      assigneeId: user.id,
      startDate: null,
      dueDate: i === 2 ? null : date(i + 1),
      followUpDate: i === 1 ? date(0) : null,
      labels: [],
      visibility: 'private',
    })),
  );
  for (const item of items) {
    if (item.projectId === 'studio' && item.dueDate && item.dueDate <= date(14))
      item.milestoneId = item.dueDate <= date(2) ? 'milestone-2' : 'milestone-1';
  }
  items[9].source = {
    provider: 'github',
    integrationId: 'github-demo',
    repository: 'demo/studio-web',
    number: 42,
    url: 'https://github.com/saynain/trestl',
    state: 'open',
    connected: true,
    lastSyncedAt: now,
  };
  items[13].source = {
    provider: 'gitea',
    integrationId: 'gitea-demo',
    repository: 'studio/platform',
    number: 18,
    url: 'https://about.gitea.com/',
    state: 'open',
    connected: true,
    lastSyncedAt: now,
  };
  const data: Bootstrap = {
    authMode: 'local',
    installation: true,
    user,
    users,
    workspace: {
      id: 'demo',
      name: 'The good work studio',
      kind: 'shared',
      ownerId: user.id,
      createdAt: now,
    },
    projects,
    projectUpdates: [
      {
        id: 'launch-update',
        projectId: 'studio',
        authorId: users[1].id,
        health: 'on_track',
        createdAt: now,
        body: 'The first walkthrough is complete. Sam is checking the homepage copy while Alex finishes the setup guide. We’ll invite three teams once both are ready.',
      },
    ],
    items,
    relations: [{ id: 'dependency-1', itemId: 'task-1', targetId: 'task-4', kind: 'blocks' }],
    views: [
      {
        id: 'high-priority',
        name: 'High priority',
        icon: 'flag',
        filters: { priority: 'high' },
        layout: 'list',
        userId: user.id,
      },
      {
        id: 'ideas',
        name: 'Ideas & someday',
        icon: 'lightbulb',
        filters: { type: 'idea' },
        layout: 'board',
        userId: user.id,
      },
      {
        id: 'upcoming',
        name: 'Upcoming deadlines',
        icon: 'calendar',
        filters: { due: 'upcoming' },
        layout: 'list',
        userId: user.id,
      },
    ],
    links: [
      {
        id: 'repo-link',
        projectId: 'studio',
        itemId: null,
        title: 'Trestl on GitHub',
        url: 'https://github.com/saynain/trestl',
        kind: 'repository',
      },
    ],
    milestones: [
      {
        id: 'milestone-1',
        projectId: 'studio',
        title: 'First public release',
        dueDate: date(14),
        completed: false,
        revision: 1,
      },
      {
        id: 'milestone-2',
        projectId: 'studio',
        title: 'Design direction agreed',
        dueDate: date(2),
        completed: false,
        revision: 1,
      },
    ],
  };
  const activity: Activity[] = [
    {
      id: 'comment-1',
      itemId: 'task-1',
      userId: 'demo-jamie',
      kind: 'comment',
      body: 'The warmer direction feels right. Let’s try it with real product content.',
      createdAt: now,
    },
  ];
  // Sample history for the activity calendar, with creation preceding every event.
  const stamp = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();
  data.projects.forEach((project) => {
    project.createdAt = stamp(220);
  });
  data.items.forEach((item, index) => {
    item.createdAt = stamp(200 - index * 3);
  });
  for (let daysAgo = 1; daysAgo <= 120; daysAgo++) {
    if (daysAgo % 7 === 0 || daysAgo % 5 === 0) continue;
    for (let entry = 0; entry < 1 + (daysAgo % 3); entry++) {
      const item = data.items[(daysAgo + entry) % data.items.length];
      activity.push({
        id: `demo-history-${daysAgo}-${entry}`,
        itemId: item.id,
        userId:
          item.visibility === 'private'
            ? item.creatorId
            : users[(daysAgo + entry) % users.length].id,
        kind: 'comment',
        body: 'Reviewed progress with the team and noted the next step.',
        createdAt: stamp(daysAgo),
      });
    }
  }
  const box = (id: string, x: number, color: string) => ({
    id,
    type: 'rectangle',
    x,
    y: 120,
    width: 190,
    height: 100,
    angle: 0,
    strokeColor: '#343b32',
    backgroundColor: color,
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: { type: 3 },
    seed: 4,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: [],
    updated: 1,
    link: null,
    locked: false,
  });
  const label = (id: string, x: number, text: string) => ({
    ...box(id, x, 'transparent'),
    type: 'text',
    y: 156,
    width: 170,
    height: 25,
    originalText: text,
    text,
    fontSize: 20,
    fontFamily: 1,
    textAlign: 'center',
    verticalAlign: 'middle',
    baseline: 18,
    containerId: null,
    autoResize: true,
    lineHeight: 1.25,
  });
  const canvases: ProjectCanvas[] = [
    {
      id: 'launch-map',
      projectId: 'studio',
      workspaceId: 'demo',
      title: 'From idea to launch',
      collectionId: null,
      revision: 1,
      createdBy: user.id,
      updatedBy: user.id,
      createdAt: now,
      updatedAt: now,
      scene: {
        elements: [
          box('idea', 80, '#f7dfce'),
          label('idea-label', 90, 'Find the idea'),
          box('make', 340, '#e5ecd7'),
          label('make-label', 350, 'Make it real'),
          box('share', 600, '#dce9f2'),
          label('share-label', 610, 'Share the work'),
        ],
        appState: { viewBackgroundColor: '#fdfcf9', gridSize: null },
        files: {},
      },
    },
  ];
  const connection: AgentConnection = {
    id: 'demo-agent',
    name: 'Studio assistant',
    kind: 'token',
    scope: 'write',
  };
  const agentEvents: AgentEvent[] = [
    {
      id: 'demo-edit',
      at: now,
      connection,
      count: 1,
      tool: 'update_work_item',
      outcome: 'changed',
      item: items[2],
      changes: [{ field: 'status', before: 'in_progress', after: 'in_review' }],
    },
    {
      id: 'demo-priority',
      at: new Date(Date.parse(now) - 90_000).toISOString(),
      connection,
      count: 1,
      tool: 'update_work_item',
      outcome: 'changed',
      item: items[7],
      changes: [{ field: 'priority', before: 'medium', after: 'high' }],
    },
    {
      id: 'demo-search',
      at: new Date(Date.parse(now) - 120_000).toISOString(),
      connection,
      count: 1,
      tool: 'list_ready_work',
      outcome: 'read',
      project: projects[0],
    },
  ];
  return { data, activity, agentEvents, canvases, collections: [] as CanvasCollection[] };
}
