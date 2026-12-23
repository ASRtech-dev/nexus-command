import type { ReactNode } from 'react';
import {
    Activity,
    ArrowLeft,
    Calculator,
    CheckCircle2,
    ClipboardCheck,
    FileSearch,
    FolderCheck,
    GitBranch,
    History,
    Layers,
    LayoutDashboard,
    Lock,
    Mail,
    Quote,
    Rocket,
    ShieldCheck,
    SlidersHorizontal,
    Sparkles,
    TrendingUp,
    UserCheck,
    type LucideIcon,
} from 'lucide-react';
import type { StudioStage } from './StudioJourney';

interface StageGuide {
    title: string;
    icon: LucideIcon;
    body: ReactNode;
    done: string;
    pills: { icon: LucideIcon; text: string }[];
}

function guideFor(stage: StudioStage, target: boolean): StageGuide {
    switch (stage) {
        case 'overview':
            return {
                title: 'Overview',
                icon: LayoutDashboard,
                body: (
                    <>
                        The process at a glance. Click any tile to open that step.
                    </>
                ),
                done: 'Hover a figure for its detail.',
                pills: [
                    { icon: CheckCircle2, text: 'In use, proposal or replaced at a glance' },
                    { icon: History, text: 'Latest activity from the audit trail' },
                ],
            };
        case 'evidence':
            return {
                title: 'Evidence',
                icon: FileSearch,
                body: (
                    <>
                        Gather what your team already has about this process: interviews, emails, exports, work
                        instructions or meeting notes. Each file is <strong>pseudonymized locally</strong> before it is
                        indexed, and you decide which files belong to this process.
                    </>
                ),
                done: 'You finish this stage when the files that describe the process are linked to it.',
                pills: [
                    { icon: ShieldCheck, text: 'Local pseudonymization before indexing' },
                    { icon: FolderCheck, text: 'Knowledge kept per company' },
                ],
            };
        case 'current_map':
            return {
                title: 'Current map',
                icon: GitBranch,
                body: (
                    <>
                        Turn the linked evidence into a <strong>map of how the work is done today</strong> (As-Is):
                        steps, roles, times and volume. The AI drafts it with quotes from your files; <strong>nothing is
                        saved until you review and apply it</strong>.
                    </>
                ),
                done: 'You finish this stage when the current map reflects reality and is saved.',
                pills: [
                    { icon: Quote, text: 'Every step backed by a quote' },
                    { icon: UserCheck, text: 'You review before saving' },
                ],
            };
        case 'diagnosis':
            return {
                title: 'Diagnosis',
                icon: Activity,
                body: (
                    <>
                        Measure the health of the current process (<strong>OPI-P</strong>), find bottlenecks and waiting
                        time, and estimate the savings of improving it. All figures are calculated by
                        <strong> deterministic code, not by the AI</strong>.
                    </>
                ),
                done: 'You finish this stage when you know which problems to fix first and what they cost.',
                pills: [
                    { icon: Calculator, text: '100% deterministic math' },
                    { icon: Layers, text: '17 Lean Six Sigma frameworks' },
                    { icon: TrendingUp, text: 'Conservative ROI' },
                ],
            };
        case 'target':
            return {
                title: 'Target design',
                icon: Sparkles,
                body: target ? (
                    <>
                        Shape the <strong>proposed way of working</strong> (To-Be). Edit the map, compare it with the
                        current process and save a revision. Nothing changes for the team until the design is approved
                        and rolled out.
                    </>
                ) : (
                    <>
                        Create the <strong>proposed way of working</strong> (To-Be) from this current process, or design
                        one from scratch. The current process stays in use while you design.
                    </>
                ),
                done: 'You finish this stage when a saved revision is ready for someone to approve.',
                pills: [
                    { icon: SlidersHorizontal, text: 'Visual editor with undo' },
                    { icon: GitBranch, text: 'Side-by-side comparison with the As-Is' },
                ],
            };
        case 'approval':
            return {
                title: 'Approval',
                icon: ShieldCheck,
                body: (
                    <>
                        A person reviews the saved design and the <strong>As-Is → To-Be dossier</strong> (what changes
                        and why), then signs it off. The approval is tied to that exact revision: editing the design
                        again needs a new approval. <strong>Approved does not mean implemented</strong>.
                    </>
                ),
                done: 'You finish this stage when the current revision is approved.',
                pills: [
                    { icon: UserCheck, text: 'Human sign-off, never automatic' },
                    { icon: Lock, text: 'Tied to one revision' },
                ],
            };
        case 'sop':
            return {
                title: target ? 'Target SOP' : 'Current SOP',
                icon: ClipboardCheck,
                body: target ? (
                    <>
                        Write the <strong>procedure for the new way of working</strong>, generated from the approved
                        target map. Edit it, approve it, download the controlled PDF and send it to the team, who
                        confirm they have read it.
                    </>
                ) : (
                    <>
                        Write the <strong>procedure for how the work is done today</strong>, generated from the current
                        map. Useful to standardize today’s practice even before any redesign.
                    </>
                ),
                done: 'You finish this stage when the SOP is approved.',
                pills: [
                    { icon: ClipboardCheck, text: 'ISO 9001 style document' },
                    { icon: History, text: 'Every version kept' },
                    { icon: Mail, text: 'Sent to the team with read receipts' },
                ],
            };
        case 'rollout':
            return {
                title: 'Rollout',
                icon: Rocket,
                body: (
                    <>
                        Prepare the approved design for production: check readiness and the <strong>Go/No-Go release
                        gate</strong>, then prepare the automation draft. Drafts are created <strong>inactive</strong>
                        until someone reviews and turns them on. The SOP is shared with the team from the SOP stage.
                    </>
                ),
                done: 'You finish this stage when the team works with the new process.',
                pills: [
                    { icon: CheckCircle2, text: 'Go/No-Go release gate' },
                    { icon: Lock, text: 'Automations inactive until reviewed' },
                ],
            };
    }
}

/** "What is this stage for?" card shown at the top of every Studio stage. */
export function StudioStageIntro({ stage, target, facts, onOverview }: { stage: StudioStage; target: boolean; facts?: ReactNode; onOverview?: () => void }) {
    const guide = guideFor(stage, target);
    const Icon = guide.icon;
    return (
        <section className="discovery-intro studio-stage-intro" aria-label={`Guide to the ${guide.title} stage`}>
            <span className="discovery-intro__icon" aria-hidden="true">
                <Icon size={20} />
            </span>
            <div className="discovery-intro__content">
                <div className="studio-stage-intro__top">
                    <span className="studio-stage-intro__eyebrow">You are in · {guide.title}</span>
                    {onOverview && stage !== 'overview' && (
                        <button type="button" className="btn btn--secondary btn--sm studio-stage-intro__overview" onClick={onOverview}>
                            <ArrowLeft size={13} aria-hidden="true" /> Back to overview
                        </button>
                    )}
                </div>
                <h3 className="discovery-intro__title">What is the {guide.title} stage for?</h3>
                <p className="discovery-intro__body">{guide.body}</p>
                {facts}
                <p className="studio-stage-intro__done">
                    <CheckCircle2 size={13} aria-hidden="true" /> {guide.done}
                </p>
                <div className="discovery-intro__highlights">
                    {guide.pills.map(pill => {
                        const PillIcon = pill.icon;
                        return (
                            <span key={pill.text} className="discovery-intro__pill">
                                <PillIcon size={12} aria-hidden="true" />
                                {pill.text}
                            </span>
                        );
                    })}
                </div>
            </div>
        </section>
    );
}
