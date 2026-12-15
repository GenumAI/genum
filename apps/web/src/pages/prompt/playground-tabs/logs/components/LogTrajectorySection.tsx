import { useQuery } from "@tanstack/react-query";

import { StepRow } from "@/components/steps/StepRow";
import { TurnSection } from "@/components/steps/TurnSection";
import { turnsOf } from "@genum/steps";
import { isSingleAnswer } from "@/lib/spansToSteps";
import { trajectoryQuery } from "@/lib/traceSpansQuery";

interface LogTrajectorySectionProps {
	traceId: string;
	/**
	 * The log row's own input. Only the fallback for the opening question: a session that
	 * recorded its model calls' input says what it opened with itself, and a later turn's
	 * row holds the question only as history kept it.
	 */
	logInput?: string;
	/**
	 * Set when the run's content was deleted by the log retention setting: an empty
	 * trajectory then says that, not that the run recorded nothing.
	 */
	contentExpiredText?: string;
}

export function LogTrajectorySection({
	traceId,
	logInput,
	contentExpiredText,
}: LogTrajectorySectionProps) {
	const { data, isLoading, isError } = useQuery(trajectoryQuery(traceId));

	// Every run opens a session now, so almost every log row has a trace and this
	// component mounts on almost every log. A session of one plain answer has nothing to
	// show -- one row repeating the output field already on screen above it -- so it
	// renders nothing at all rather than a header over a duplicate. The same silence
	// covers the load: the alternative is a "Trajectory / Loading the trace…" box
	// flashing on every plain log and then vanishing.
	//
	// An EMPTY list is excluded deliberately -- that is a session whose turn was
	// abandoned, and "This run recorded no steps." below is the thing worth saying
	// about it.
	if (isLoading || (data && !isError && data.steps.length > 0 && isSingleAnswer(data.steps)))
		return null;

	// The conversation starts with what was asked. The steps start after it -- the question
	// is a testcase's input, not a step -- so without this the first turn opened on the
	// model answering nothing.
	const opening = data?.input || logInput;
	const showOpening = Boolean(opening?.trim()) && data?.steps[0]?.kind !== "user";

	return (
		<div>
			<p className="mb-1 font-medium text-xs leading-none tracking-normal text-muted-foreground">
				Steps
			</p>
			<div className="rounded-[6px] border p-4">
				{/* An empty list and a failed read look identical if the failure is silent,
				    and they mean opposite things: "this run called no tools" versus "we
				    could not tell you what it did".
				    A failure can also arrive while a previous read's steps are still cached
				    -- a background refetch on window focus is enough. Hiding them would drop
				    a chain the author was reading, and showing them under a bare error would
				    leave them unable to tell whether it is current, so the message says which
				    of the two situations this is. */}
				{isError && (
					<p className="text-sm text-destructive">
						{data && data.steps.length > 0
							? "Couldn't refresh — showing the last loaded steps."
							: "The recorded trace could not be loaded."}
					</p>
				)}
				{data && data.steps.length === 0 && !isLoading && !isError && (
					<p className="text-sm text-muted-foreground">
						{contentExpiredText ?? "This run recorded no steps."}
					</p>
				)}
				{data && data.steps.length > 0 && (
					<div className="flex flex-col gap-4">
						{/* A recorded trace has no truncation and no comparison of its own --
						    it is simply what happened -- so every turn is fully live and
						    nothing here forces a turn open by default the way a mismatch or
						    a live cut would in the panel. */}
						{turnsOf(data.steps).map((turn, turnPosition) => {
							const withOpening = turnPosition === 0 && showOpening;
							const stepCount = turn.steps.length + (withOpening ? 1 : 0);
							return (
								<TurnSection
									key={turn.start}
									turnNumber={turnPosition + 1}
									liveStepCount={stepCount}
									totalStepCount={stepCount}
								>
									{withOpening && opening && (
										<StepRow step={{ kind: "user", text: opening }} readOnly />
									)}
									{turn.steps.map((step, position) => {
										// The row's flat index -- what `unreadableArgsIndices`
										// addresses it by.
										const index = turn.start + position;
										return (
											<StepRow
												key={`${step.kind}-${index}`}
												step={step}
												unreadableArgs={data.unreadableArgsIndices.has(
													index,
												)}
												readOnly
											/>
										);
									})}
								</TurnSection>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}
