/**
 * Taxonomy v2 proposal: folders are topics only; "type" folders become tags (reviewed and applied by the user).
 * Reasoning (from the first accuracy test, 9 Oct 2026):
 *  - Open source, Dev tips, Indie tools / apps describe WHAT KIND of post it is, not what it's about. A Flutter package
 *    released as open source fits Flutter / Dart and Open source at once, so no model can pick "the one" folder.
 *    They become tags any post can carry (Jev answers a yes/no question for each).
 *  - Misc is a leftover bin (memes, jokes, one-off links). A "Misc" tag would carry no information, so it is dissolved:
 *    its posts are re-filed by topic (most land in Media / visual) or wait in To sort.
 *  - Media / visual stays a folder: 29 of its 43 posts are genuinely one topic (film stills, photography, art, memes:
 *    non-tech visual culture). Its description is sharpened so bare GitHub links stop landing there.
 *  - Dev tips / Open source / Indie tools contain ~30 posts about terminals, CLIs, git, Rust/Go/C++, backend and
 *    incident write-ups that no topic folder covers, so one topic folder is added: Dev tools / CLI.
 *  - "Free resource" is already a tag (no folder), so nothing to convert.
 */
export type PlanFolder = { slug: string; name: string; description: string; not_for: string; typical: string };
export type Plan = {
  id: string;
  convert: { slug: string; tag: string; key: string; criteria: string }[];
  dissolve: { slug: string; why: string }[];
  add: PlanFolder[];
  /** sharper "what" / "not for" / typical for the folders that stay (keyed by slug; only applied to active folders) */
  describe: Record<string, Omit<PlanFolder, "slug" | "name">>;
  keep_note: Record<string, string>;
  /** v4: fold a folder into another. Its posts move as they are (labels kept) and get `tag`, a yes/no tag Jev keeps asking. */
  merge?: { slug: string; into: string; tag: string; key: string; criteria: string; replaces?: string[] }[];
  /** v4: new names (and tag labels) for folders that stay */
  rename?: Record<string, { name: string; tag_label: string }>;
  /** v4: kind-of-save tags that belong to no folder (Jev yes/no questions) */
  kind_tags?: { key: string; label: string; criteria: string }[];
  /** v4: tags already on posts that get a new name */
  rename_tags?: Record<string, string>;
  /** v4: the preview re-files EVERY post under the new folder list (not only the converted folders) and installs the filing guide */
  relabel?: "all";
};

export const PLAN_V2: Plan = {
  id: "topics-v2",
  convert: [
    { slug: "open-source", tag: "Open source", key: "tag_open_source",
      criteria: "The post shares, announces or links open-source code: a public GitHub/GitLab repo, an open-sourced library, app, component or tool, or a 'now open source' release." },
    { slug: "dev-tips", tag: "Dev tips", key: "tag_dev_tips",
      criteria: "The post teaches a concrete, practical programming technique a developer can apply: a code snippet, config, command, debugging trick, workflow or architecture lesson." },
    { slug: "indie-tools-apps", tag: "Indie tool", key: "tag_indie_tool",
      criteria: "The post launches or shows off a small shipped product by an indie maker or small team (utility app, browser extension, menu-bar app, website, SaaS), or gives advice on launching one." },
  ],
  dissolve: [
    { slug: "misc", why: "A leftover bin; a Misc tag would carry no information. Its posts are re-filed by topic or wait in To sort." },
  ],
  add: [
    { slug: "dev-tools-cli", name: "Dev tools / CLI",
      description: "General software engineering outside the platform folders: terminals and shells (Ghostty, tmux, zsh), CLIs, editors and IDEs, git and GitHub workflow, backend, databases, systems languages (Rust, Go, C++), security and outage write-ups",
      not_for: "Flutter, SwiftUI/iOS, web frontend or AI-agent tooling (use those folders); Claude Code (Claude Code)",
      typical: "Ghostty configs, git aliases, Rust crates, Cloudflare/backend tricks, incident breakdowns" },
  ],
  describe: {
    "claude-code": {
      description: "Anthropic's Claude Code specifically: prompts and CLAUDE.md, slash commands, hooks, subagents, Claude Code plugins and skills, Claude desktop mods, Anthropic release notes",
      not_for: "Other coding agents or general agent tooling such as Codex, Cursor, MCP servers or agent frameworks (AI · agents)",
      typical: "CLAUDE.md tips, CC hooks and subagents, CC plugins, Anthropic updates" },
    "ai-agents": {
      description: "AI coding assistants and agents other than Claude Code: OpenAI Codex, Cursor, Copilot, Gemini CLI, MCP servers, agent skills, multi-agent workflows, LLM tooling and AI model news",
      not_for: "Anything specific to Claude Code (Claude Code); AI image generation (AI · image / MJ); a website whose subject is the UI even if AI built it (Web / frontend)",
      typical: "Codex workflows, Cursor rules, MCP servers, agent skills, model launches" },
    "ai-image-mj": {
      description: "Generative images and video: Midjourney srefs and prompts, ChatGPT or Gemini image prompts, AI art workflows, AI avatars",
      not_for: "Coding agents (AI · agents); hand-made art, film stills or photos (Media / visual)",
      typical: "MJ sref codes, image prompt recipes, AI avatars" },
    "flutter-dart": {
      description: "Anything built with Flutter or Dart: pub.dev packages, widgets, Flutter animations and UI, state management, Dart language features and tooling. The platform wins over the effect: a Flutter animation or bottom sheet goes here",
      not_for: "Native Apple code (SwiftUI / iOS); framework-agnostic motion ideas with no Flutter code (Animations / motion)",
      typical: "pub.dev packages, Flutter animations, Dart patterns, state management" },
    "swiftui-ios": {
      description: "Native Apple-platform development: SwiftUI, UIKit, Swift, Xcode, iOS and macOS app code, Liquid Glass and .glassEffect APIs, App Store submission. The platform wins over the effect: a SwiftUI animation or glass effect goes here",
      not_for: "Shader code as the main subject, including Metal shaders (WebGPU / shaders); Apple device news and Mac apps as a user (Apple / hardware); Flutter (Flutter / Dart)",
      typical: "SwiftUI tutorials, .glassEffect tricks, Xcode tips, App Store review" },
    "webgpu-shaders": {
      description: "Shader and GPU graphics code: WebGPU, WebGL, GLSL, Metal and HLSL shaders, three.js shader materials, GPU particles and post-processing. The shader itself is the subject",
      not_for: "SwiftUI views that only use a built-in effect (SwiftUI / iOS); playful demos that are not shader-centric (Creative coding)",
      typical: "WebGPU components, Metal shaders, GLSL effects" },
    "animations-motion": {
      description: "Framework-agnostic motion design: micro-interactions, transitions, easing, loaders, Lottie and Rive, motion studies and animated UI concepts, usually shown as video",
      not_for: "Animation code in a specific framework (Flutter / Dart, SwiftUI / iOS, Web / frontend); static screens and layouts (UI design / inspo)",
      typical: "micro-interactions, scroll animations, loaders, Rive files" },
    "fonts-type": {
      description: "Typefaces and typography: font releases, free font packs, type foundries, variable fonts, typesetting tips",
      not_for: "General UI layouts that merely use nice type (UI design / inspo)",
      typical: "free font packs, typography settings, variable fonts" },
    "color-palettes": {
      description: "Colour: palettes, gradients, colour systems and tokens, colour theory",
      not_for: "Whole UI screens where colour is incidental (UI design / inspo)",
      typical: "curated palettes, gradient recipes, app colour systems" },
    "icons-assets": {
      description: "Icon packs, SVG assets, illustrations and 3D asset drops meant to be reused in designs",
      not_for: "Complete UI screens (UI design / inspo); AI-generated images (AI · image / MJ)",
      typical: "icon sets, SVG arrows, app icon widgets" },
    "ui-design-inspo": {
      description: "Static visual design: UI and UX inspiration, app and dashboard screens, Figma files and tips, design systems, component galleries, layout critique",
      not_for: "Moving interactions and transitions (Animations / motion); implementation code for websites (Web / frontend); Flutter or SwiftUI code (those folders)",
      typical: "Figma tips, UI galleries, design challenges, inspiration sites" },
    "web-frontend": {
      description: "Building for the web: HTML, CSS and Tailwind, JavaScript and TypeScript, React, Next and Svelte, shadcn components, web performance, portfolios and landing pages as built sites",
      not_for: "Design mockups without code (UI design / inspo); AI coding agents even when they write web code (AI · agents); WebGPU and shaders (WebGPU / shaders)",
      typical: "CSS tricks, React tips, shadcn components, portfolio sites" },
    "creative-coding": {
      description: "Generative and creative experiments: physics toys, ASCII art, playful interactive demos, generative art made with code",
      not_for: "Shader-centric graphics (WebGPU / shaders); product UI (UI design / inspo)",
      typical: "interactive toys, ASCII editors, generative demos" },
    "apple-hardware": {
      description: "Apple devices and the Mac as a user: iPhone, Mac and Vision Pro news, accessories, macOS tips and Mac utility apps (menu-bar apps, launchers)",
      not_for: "Writing code for Apple platforms (SwiftUI / iOS)",
      typical: "Apple accessories, macOS tips, menu-bar apps" },
    "career-growth": {
      description: "Career and growth: job hunting, interviews, salaries, building an audience on X, indie-hacker business, launching and marketing a product",
      not_for: "The product itself when the post is about its features (file by its topic)",
      typical: "interview resources, creator growth, launch advice" },
    "media-visual": {
      description: "Non-tech visual culture and fun: film stills and movie moments, photography, art and illustration, memes, jokes and viral images",
      not_for: "App or UI screenshots (UI design / inspo); design resources (Fonts, Colors, Icons); bare GitHub or tool links (file by what the link is)",
      typical: "film stills, photos, art threads, memes" },
  },
  keep_note: {
    "media-visual": "Kept as a folder: most of its posts are one real topic (film, photos, art, memes). Re-described so bare links stop landing here.",
  },
};

/** Folder descriptions from update 4 (Misc and Indie tools / apps are folders again; Media / visual is only visual work). */
export const RESTORED_DESCRIBE: Plan["describe"] = {
  misc: {
    description: "Memes, jokes, reaction posts, one-off random saves, and articles or opinions with no clear topic in the other folders",
    not_for: "Visual art and design work (Media / visual; UI design / inspo); anything with a clear topic folder",
    typical: "memes, jokes, reaction posts, random articles, hot takes" },
  "media-visual": {
    description: "Genuinely visual work: photography, film stills, art, illustration, visual drops",
    not_for: "Memes, jokes, screenshots of text, random articles (Misc); app or UI screenshots (UI design / inspo); design resources (Fonts, Colors, Icons)",
    typical: "film stills, photography, art threads, illustration" },
  "indie-tools-apps": {
    description: "Indie apps and small products people launched or built: app showcases, launch posts, side projects",
    not_for: "Developer libraries and packages (their topic folder, plus the Open source tag); Apple first-party apps and devices (Apple / hardware)",
    typical: "app launches, side projects, Chrome extensions, menu-bar utilities, small SaaS" },
};

/**
 * Taxonomy v3 (update 4): only Open source and Dev tips become tags. Indie tools / apps and Misc stay folders: removing
 * them pushed memes and random articles into Media / visual and scattered indie launches (user feedback, 9 Oct 2026).
 */
export const PLAN_V3: Plan = {
  id: "topics-v3",
  convert: PLAN_V2.convert.filter((c) => c.slug !== "indie-tools-apps"),
  dissolve: [],
  add: PLAN_V2.add,
  describe: { ...PLAN_V2.describe, ...RESTORED_DESCRIBE },
  keep_note: {
    "indie-tools-apps": "Stays a folder: indie launches and side projects are a topic of their own.",
    misc: "Stays the catch-all for memes, jokes and posts with no clear topic, so they don't crowd Media / visual.",
  },
};
/**
 * Taxonomy v4 "kinds" (11 Oct 2026, from the owner's own filing rules). Folders are topics only; WHAT KIND of save a post is
 * becomes a tag. The evidence: seven classifier variants (two models, images, reasoning, a guide) all landed within noise of
 * each other, and the posts every model got wrong sat on kind-vs-topic boundaries (Dev tools vs Apple vs Indie, Media vs
 * Misc, UI inspo vs Palettes), never between two platform folders.
 *  - Claude Code folds into AI (tag "Claude Code"); Animations folds into Design (tag "Motion"); Media / visual is dissolved.
 *  - Indie tools / apps becomes the "Launch" tag; "Tool" is a new kind tag; Dev tools / CLI becomes Engineering.
 *  - Misc is for jokes and chatter, whatever they are about, and for posts that fit no folder; a real thing goes by its topic.
 *  - Every post is re-filed by the judge under the new list; posts the owner filed by hand keep their folder (the next
 *    accuracy test surfaces the disagreements in Review labels).
 */
const AI_NOT_FOR = "Generating images or video with AI (AI images); a post whose point is the thing that was built rather than the AI that built it (file by what was built)";
export const PLAN_V4: Plan = {
  id: "kinds-v4",
  relabel: "all",
  merge: [
    { slug: "claude-code", into: "ai-agents", tag: "Claude Code", key: "tag_claude_code", replaces: ["Claude"],
      criteria: "The post is specifically about Anthropic's Claude Code: CLAUDE.md, slash commands, hooks, subagents, plugins, skills, the desktop app or mods, or an Anthropic announcement about Claude Code. Not a post that merely used Claude or mentions it among other tools." },
    { slug: "animations-motion", into: "ui-design-inspo", tag: "Motion", key: "tag_motion", replaces: ["Animation"],
      criteria: "The point of the post is movement: a transition, micro-interaction, loader, scroll or hover animation, animated UI concept, Lottie or Rive file, or motion study." },
  ],
  convert: [
    { slug: "indie-tools-apps", tag: "Launch", key: "tag_launch",
      criteria: "Someone launches or shows off a product they built: an app, website, extension, SaaS, utility or side project ('I built', 'now available', 'v1.0', 'just shipped'). Not a library release or a tutorial." },
  ],
  dissolve: [
    { slug: "media-visual", why: "Visual references belong in Design, generated images in AI images, and pretty pictures saved on a whim in Misc." },
  ],
  add: [],
  kind_tags: [
    { key: "tag_tool", label: "Tool",
      criteria: "The post is about a tool, app, CLI, extension or service someone can install or use, as opposed to a library, code snippet, design or opinion." },
  ],
  rename: {
    "ai-agents": { name: "AI", tag_label: "AI" },
    "ai-image-mj": { name: "AI images", tag_label: "AI image" },
    "ui-design-inspo": { name: "Design", tag_label: "Design" },
    "dev-tools-cli": { name: "Engineering", tag_label: "Engineering" },
    "apple-hardware": { name: "Apple", tag_label: "Apple" },
    "fonts-type": { name: "Fonts", tag_label: "Fonts" },
    "color-palettes": { name: "Colors", tag_label: "Colors" },
    "icons-assets": { name: "Icons", tag_label: "Icons" },
    "webgpu-shaders": { name: "Shaders / GPU", tag_label: "Shaders" },
    "career-growth": { name: "Career", tag_label: "Career" },
  },
  rename_tags: { "AI agents": "AI", "UI design": "Design", "Dev tools": "Engineering", "Animation": "Motion", "Claude": "Claude Code", "Indie tool": "Launch", "Visual": "Design" },
  describe: {
    "ai-agents": {
      description: "Everything AI as a subject: coding agents and assistants (Claude, Codex, Cursor, Copilot, Gemini CLI), MCP servers, agent skills and frameworks, LLM tooling, prompts for coding, model and company news. Claude Code posts live here too, tagged Claude Code",
      not_for: AI_NOT_FOR,
      typical: "Codex workflows, Cursor rules, MCP servers, Claude Code hooks, model launches" },
    "ai-image-mj": {
      description: "Generating images and video with AI: Midjourney srefs and prompts, ChatGPT or Gemini image prompts, AI art workflows, AI avatars, generated images worth keeping as reference",
      not_for: "Coding agents and AI tooling (AI)",
      typical: "MJ sref codes, image prompt recipes, AI avatars, generated reference images" },
    "flutter-dart": {
      description: "Anything built with Flutter or Dart: pub.dev packages, widgets, Flutter animations and UI, state management, Dart language features and tooling, agent skills for Flutter. The platform wins over the effect and over the kind: a Flutter animation, package launch or open-source repo goes here",
      not_for: "Native Apple code (SwiftUI / iOS); React Native, web or other frameworks (Web / frontend or their folder)",
      typical: "pub.dev packages, Flutter animations, Dart patterns, state management" },
    "swiftui-ios": {
      description: "Native Apple-platform development: SwiftUI, UIKit, Swift, Xcode, iOS and macOS app code, Liquid Glass and .glassEffect APIs, App Store submission and review. The platform wins over the effect and over the kind: a SwiftUI animation, library launch or repo goes here",
      not_for: "Shader code as the main subject, including Metal shaders (Shaders / GPU); using a Mac or iPhone rather than coding for it (Apple); Flutter (Flutter / Dart)",
      typical: "SwiftUI tutorials, .glassEffect tricks, Xcode tips, Swift packages" },
    "webgpu-shaders": {
      description: "Shader and GPU graphics code: WebGPU, WebGL, GLSL, Metal and HLSL shaders, three.js shader materials, GPU particles and post-processing. The shader itself is the subject",
      not_for: "SwiftUI views that only use a built-in effect (SwiftUI / iOS); playful demos that are not shader-centric (Creative coding)",
      typical: "WebGPU components, Metal shaders, GLSL effects" },
    "web-frontend": {
      description: "Building for the web: HTML, CSS and Tailwind, JavaScript and TypeScript, React, Next, Svelte and React Native, shadcn components, web performance, portfolios and landing pages as built sites, web component libraries including animation libraries",
      not_for: "Design mockups without code (Design); AI coding agents even when they write web code (AI); WebGPU and shaders (Shaders / GPU)",
      typical: "CSS tricks, React tips, shadcn components, hover-effect libraries, portfolio sites" },
    "creative-coding": {
      description: "Generative and creative experiments made with code: physics toys, ASCII art, playful interactive demos, generative art, interactive portfolio playgrounds",
      not_for: "Shader-centric graphics (Shaders / GPU); product UI (Design); pictures not made with code (Design or AI images)",
      typical: "interactive toys, ASCII editors, generative demos" },
    "dev-tools-cli": {
      description: "General software engineering not tied to one platform, and anything that helps the owner develop: terminals and shells (Ghostty, tmux, zsh), CLIs, editors and themes, git and GitHub, backend, databases, systems languages (Rust, Go, C++), security, performance, incident write-ups, developer utilities even when they run on a Mac",
      not_for: "Flutter, SwiftUI/iOS, web frontend or shader-specific content (those folders); AI tooling (AI); using the Mac as a user rather than as a developer (Apple)",
      typical: "Ghostty configs, git aliases, Rust crates, VS Code themes, Mac cleanup CLIs, incident breakdowns" },
    "apple-hardware": {
      description: "Apple as a company and its hardware, and the Mac or iPhone as a user: iPhone, Mac and Vision Pro devices, accessories, Apple news and announcements, macOS and iOS tips, terminal one-liners that improve the Mac experience, utility apps for using the Mac",
      not_for: "Writing code for Apple platforms (SwiftUI / iOS); developer tooling that happens to run on a Mac (Engineering)",
      typical: "Apple accessories, macOS defaults one-liners, menu-bar utilities, Apple event news" },
    "ui-design-inspo": {
      description: "Visual design reference: UI and UX inspiration, app and web screens, motion and micro-interactions, Figma files and plugins, design systems, component galleries, layout critique, illustration and visual references worth returning to",
      not_for: "Fonts, colour palettes and icons as assets (their folders); implementation code (the platform folders); images made with AI (AI images); phone wallpapers (Misc)",
      typical: "Figma tips, UI galleries, micro-interactions, design challenges, inspiration sites" },
    "fonts-type": {
      description: "Typefaces and typography: font releases, free font packs, type foundries, variable fonts, typesetting tips, and tools that make or pick fonts",
      not_for: "General UI layouts that merely use nice type (Design)",
      typical: "free font packs, typography settings, variable fonts, font tools" },
    "color-palettes": {
      description: "Colour as the subject: palettes, gradients, colour systems and tokens, colour theory, and tools or plugins that make palettes or gradients",
      not_for: "Whole UI screens where colour is incidental (Design)",
      typical: "curated palettes, gradient collections, mesh-gradient plugins, app colour systems" },
    "icons-assets": {
      description: "Icon packs, SVG assets, illustrations and 3D asset drops meant to be reused in designs, and tools that make them",
      not_for: "Complete UI screens (Design); AI-generated images (AI images)",
      typical: "icon sets, SVG arrows, app icon widgets, icon generators" },
    "career-growth": {
      description: "Career and growth: job hunting, interviews, salaries, building an audience on X, indie-hacker business, launching and marketing a product, App Store ads and ASO",
      not_for: "The product itself when the post is about its features (file by its topic)",
      typical: "interview resources, creator growth, launch advice, ASO threads" },
    misc: {
      description: "Jokes and chatter, whatever they are about: memes, jokes, funny screenshots and stories, reactions, rants, film stills, people and pets, ordinary photos, games, wallpapers and phone home screens, open-ended questions to followers, personal updates, general news. Also anything that fits no other folder",
      not_for: "A real thing with a topic, even when the post is short, unexplained, promotional or has a funny caption: a tool, product, repo, site, portfolio, screen, artwork, tutorial or tip (that topic's folder)",
      typical: "programming memes, 'Claude fixed my WiFi' stories, cat pictures, film stills, wallpapers, questions to followers" },
  },
  keep_note: {
    misc: "Stays, redefined: jokes and chatter whatever they are about, and posts that fit no folder.",
  },
};

/** Every plan the app can preview and apply, newest first. */
export const PLANS: Record<string, Plan> = { [PLAN_V4.id]: PLAN_V4, [PLAN_V3.id]: PLAN_V3 };
/** The plan the Taxonomy change screen offers by default: the newest one whose folders still exist (see defaultPlan). */
export const CURRENT_PLAN = PLAN_V3;

export const convertedSlugs = (p: Plan = CURRENT_PLAN) => new Set([...p.convert.map((c) => c.slug), ...p.dissolve.map((d) => d.slug)]);
/** Folders a plan removes from the active list: converted, dissolved and merged. */
export const goneSlugs = (p: Plan) => new Set([...convertedSlugs(p), ...(p.merge ?? []).map((m) => m.slug)]);
/** Where a merged folder's posts go (identity for everything else). */
export const mergedInto = (p: Plan, slug: string | null | undefined) => (slug ? (p.merge ?? []).find((m) => m.slug === slug)?.into ?? slug : slug);

/** Tag labels the plan introduces (asked by Jev in the preview, added to converted_tags on Apply). */
export function planTags(plan: Plan) {
  return [
    ...plan.convert.map((c) => ({ key: c.key, label: c.tag, criteria: c.criteria, from: c.slug })),
    ...(plan.merge ?? []).map((m) => ({ key: m.key, label: m.tag, criteria: m.criteria, from: m.slug, ...(m.replaces ? { replaces: m.replaces } : {}) })),
    ...(plan.kind_tags ?? []).map((k) => ({ key: k.key, label: k.label, criteria: k.criteria, from: `kind:${k.key}` })),
  ];
}

/** The kind tags a new library starts with: what the plans above left an older one with. */
export const startingTags = (p: Plan) => planTags({ ...p, convert: [...PLAN_V3.convert, ...p.convert] });
