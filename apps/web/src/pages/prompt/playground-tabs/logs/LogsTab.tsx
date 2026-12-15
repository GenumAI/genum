"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useParams } from "react-router-dom";

import { Button } from "@/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { LogsFilter } from "@/pages/logs/components/LogsFilter";
import { LogRetentionNotice } from "@/pages/logs/components/LogRetentionNotice";
import { LogDetailsDialog } from "@/pages/prompt/playground-tabs/logs/components/LogDetailsDialog";
import { LogsTableSkeleton } from "@/pages/prompt/playground-tabs/playground/utils/playgroundSkeletons";
import { LogsTable } from "./components/LogsTable";
import { useLogsData } from "./hooks/useLogsData";
import { useLogsFilters } from "./hooks/useLogsFilters";
import { useLogsPagination } from "./hooks/useLogsPagination";
import { useAddTestcaseFromLog } from "./hooks/useAddTestcaseFromLog";
import { TestcaseStepPickerDialog } from "@/components/dialogs/TestcaseStepPickerDialog";
import { useLogDetail } from "./hooks/useLogDetail";
import type { Log } from "@/types/logs";

export default function LogsTab() {
	const { id, tab } = useParams<{ id: string; tab: string }>();
	const promptId = id ? Number(id) : undefined;
	const isActive = tab === "logs";

	const { logsFilter, setLogsFilter, queryInput, handleQueryChange } = useLogsFilters();
	const { page, setPage, pageSize, getTotalPages, visiblePages, handlePageSizeChange } =
		useLogsPagination();

	const [selectedLog, setSelectedLog] = useState<Log | null>(null);
	const [isLogDetailsOpen, setIsLogDetailsOpen] = useState(false);
	const [isInputExpanded, setIsInputExpanded] = useState(false);
	const [isOutputExpanded, setIsOutputExpanded] = useState(false);

	const { logs, total, retention, isInitialLoadingLogs, isLogsError } = useLogsData({
		promptId,
		page,
		pageSize,
		logsFilter,
		isActive,
	});

	const { logDetail, isLoadingLogDetail } = useLogDetail({
		log: selectedLog,
		enabled: isLogDetailsOpen,
		promptId,
	});

	const { handleAddTestcaseFromLog, creatingTestcase, stepPicker } = useAddTestcaseFromLog({
		promptId,
		selectedLog,
		logDetail,
	});

	useEffect(() => {
		if (logsFilter.query !== undefined) {
			setPage(1);
		}
	}, [logsFilter.query, setPage]);

	const totalPages = getTotalPages(total);
	const pagesToRender = visiblePages(total);

	const handlePrevPage = () => {
		if (page > 1) setPage((prev) => prev - 1);
	};

	const handleNextPage = () => {
		if (page < totalPages) setPage((prev) => prev + 1);
	};

	const handleLogClick = useCallback((log: Log) => {
		setSelectedLog(log);
		setIsLogDetailsOpen(true);
		setIsInputExpanded(false);
		setIsOutputExpanded(false);
	}, []);

	return (
		<div className="w-full min-w-0 bg-background px-3 py-8 text-foreground lg:pr-6">
			<div className="pb-6">
				<LogsFilter
					filter={logsFilter}
					setFilter={setLogsFilter}
					promptNames={[]}
					showQueryField={true}
					queryInput={queryInput}
					onQueryChange={handleQueryChange}
				/>
			</div>

			<div className="pb-4 empty:hidden">
				<LogRetentionNotice retention={retention} />
			</div>

			<div className="w-full min-w-0 overflow-x-auto">
				{isLogsError ? (
					<div className="p-6 text-center text-destructive">Can't find logs</div>
				) : null}

				{isInitialLoadingLogs ? (
					<LogsTableSkeleton />
				) : (
					<LogsTable
						logs={logs}
						isFetching={isInitialLoadingLogs}
						onLogClick={handleLogClick}
						showPromptColumn={false}
					/>
				)}

				<div className="mt-4 flex w-full flex-wrap items-center justify-between gap-3 px-0 py-3">
					<div className="flex items-center gap-3">
						<span className="text-sm text-muted-foreground">
							Page {page} / {totalPages}
						</span>
					</div>
					<div className="flex w-full flex-wrap items-center justify-end gap-3 sm:w-auto sm:gap-4">
						<span className="text-[14px] text-muted-foreground">Rows:</span>
						<Select value={String(pageSize)} onValueChange={handlePageSizeChange}>
							<SelectTrigger className="w-16 h-8 text-xs px-2">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="10">10</SelectItem>
								<SelectItem value="20">20</SelectItem>
								<SelectItem value="50">50</SelectItem>
								<SelectItem value="100">100</SelectItem>
							</SelectContent>
						</Select>
						<div className="flex flex-wrap items-center justify-end gap-2">
							<Button
								variant="outline"
								size="sm"
								disabled={page === 1}
								onClick={handlePrevPage}
								className="h-9"
							>
								<ChevronLeft className="h-4 w-4 mr-1" />
								Prev
							</Button>

							{pagesToRender.map((value) => (
								<Button
									key={value}
									variant={value === page ? "default" : "outline"}
									size="icon"
									onClick={() => setPage(value)}
									aria-current={value === page ? "page" : undefined}
								>
									{value}
								</Button>
							))}

							<Button
								variant="outline"
								size="sm"
								disabled={page >= totalPages}
								onClick={handleNextPage}
								className="h-9"
							>
								Next
								<ChevronRight className="h-4 w-4 ml-1" />
							</Button>
						</div>
					</div>
				</div>
			</div>

			<LogDetailsDialog
				open={isLogDetailsOpen}
				onOpenChange={setIsLogDetailsOpen}
				selectedLog={selectedLog}
				logDetail={logDetail}
				isLoadingLogDetail={isLoadingLogDetail}
				isInputExpanded={isInputExpanded}
				setIsInputExpanded={setIsInputExpanded}
				isOutputExpanded={isOutputExpanded}
				setIsOutputExpanded={setIsOutputExpanded}
				handleAddTestcaseFromLog={handleAddTestcaseFromLog}
				creatingTestcase={creatingTestcase}
				retention={retention}
				promptNames={[]}
				isSinglePromptPage={true}
			/>

			{stepPicker.open && <TestcaseStepPickerDialog {...stepPicker} />}
		</div>
	);
}
