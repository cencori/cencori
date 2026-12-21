"use client";

import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/components/ui/table";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Search, MoreHorizontal, ShieldBan, ShieldCheck, ChevronLeft, ChevronRight } from "lucide-react";
import { MetricCard } from "@/components/dashboard/project-overview/ProjectOverviewDashboard";
import {
  fmtNum,
  compactNum,
  formatTokens,
  formatCurrency,
  revenueCardConfig,
  formatRelativeTime,
} from "./format";
import type { RevenuePageState } from "./useRevenuePage";

export function CustomersTab({ page }: { page: RevenuePageState }) {
  const {
    euStats,
    activityCardData,
    euStatsLoading,
    reduceMotion,
    handleEuSearch,
    euSearchInput,
    setEuSearchInput,
    ratePlansList,
    euRatePlanFilter,
    setEuRatePlanFilter,
    setEuPage,
    euStatusFilter,
    setEuStatusFilter,
    euIsLoading,
    users,
    euSearch,
    setExpandedRow,
    expandedRow,
    toggleStatusMutation,
    assignPlanMutation,
    dailyUsage,
    pagination,
    euPage,
  } = page;

  return (
    <div className="space-y-6">
      <section aria-labelledby="customer-overview-heading">
        <header className="mb-4 flex items-end justify-between gap-4">
          <div>
            <h2 id="customer-overview-heading" className="text-sm font-medium tracking-[-0.015em]">Customer overview</h2>
            <p className="mt-1 text-[10px] text-muted-foreground">Daily customer activity, usage, and revenue.</p>
          </div>
          <span className="text-xs text-muted-foreground">
            Last 30 days
          </span>
        </header>

        <div className="grid gap-4 lg:grid-cols-2">
          {([
            { title: "Total customers", detail: "All identified customers", key: "total_customers", color: "#3b82f6", value: euStats ? fmtNum(euStats.total_end_users) : "0", format: fmtNum, axis: compactNum },
            { title: "Active customers", detail: "Unique customers in this period", key: "active_customers", color: "#22c55e", value: euStats ? fmtNum(euStats.active_end_users) : "0", format: fmtNum, axis: compactNum },
            { title: "Tokens", detail: "Metered AI usage", key: "tokens", color: "#8b5cf6", value: euStats ? formatTokens(euStats.total_tokens) : "0", format: formatTokens, axis: formatTokens },
            { title: "Revenue", detail: "Gross customer revenue", key: "revenue", color: "#10b981", value: euStats ? formatCurrency(euStats.customer_revenue_usd) : "$0.00", format: formatCurrency, axis: formatCurrency },
          ] as const).map((card) => (
            <MetricCard
              key={card.key}
              config={revenueCardConfig(card)}
              data={activityCardData}
              loading={euStatsLoading}
              hasData={activityCardData.some((point) => Number(point[card.key] ?? 0) > 0)}
              reduceMotion={reduceMotion}
            />
          ))}
        </div>
      </section>

      <section className="overflow-hidden rounded-lg border border-border/40 bg-muted/30" aria-labelledby="customer-directory-heading">
        <header className="flex flex-col gap-4 border-b border-border/40 px-4 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 id="customer-directory-heading" className="text-sm font-medium tracking-[-0.015em]">Customer directory</h2>
            <p className="mt-1 text-[10px] text-muted-foreground">Usage, pricing, and access for every identified customer.</p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <form
              className="flex h-8 min-w-0 items-center rounded-md border border-border/40 bg-background/55 pl-2.5 focus-within:border-foreground/20 sm:w-56"
              onSubmit={(event) => { event.preventDefault(); handleEuSearch(); }}
            >
              <input
                value={euSearchInput}
                onChange={(event) => setEuSearchInput(event.target.value)}
                placeholder="Search customers"
                className="min-w-0 flex-1 bg-transparent text-[10px] outline-none placeholder:text-muted-foreground/65"
                aria-label="Search customers"
              />
              <button type="submit" className="flex size-8 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:text-foreground" aria-label="Submit customer search">
                <Search className="size-3.5" />
              </button>
            </form>

            {ratePlansList.length > 0 && (
              <Select value={euRatePlanFilter} onValueChange={(value) => { setEuRatePlanFilter(value); setEuPage(1); }}>
                <SelectTrigger className="h-8 w-full bg-background/55 text-[10px] shadow-none sm:w-32"><SelectValue placeholder="All plans" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" className="text-xs">All plans</SelectItem>
                  {ratePlansList.map((plan) => (
                    <SelectItem key={plan.id} value={plan.id} className="text-xs">{plan.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            <Select value={euStatusFilter} onValueChange={(value) => { setEuStatusFilter(value); setEuPage(1); }}>
              <SelectTrigger className="h-8 w-full bg-background/55 text-[10px] shadow-none sm:w-28"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">All status</SelectItem>
                <SelectItem value="active" className="text-xs">Active</SelectItem>
                <SelectItem value="blocked" className="text-xs">Blocked</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </header>

        <div className="overflow-x-auto">
          <Table>
          <TableHeader className="bg-background/20">
            <TableRow className="border-border/40 hover:bg-transparent">
              <TableHead className="h-8 w-[140px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">External ID</TableHead>
              <TableHead className="h-8 w-[130px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Name</TableHead>
              <TableHead className="h-8 w-[90px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Plan</TableHead>
              <TableHead className="h-8 w-[80px] text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Requests</TableHead>
              <TableHead className="h-8 w-[80px] text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Tokens</TableHead>
              <TableHead className="h-8 w-[70px] text-right text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Cost</TableHead>
              <TableHead className="h-8 w-[80px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Last seen</TableHead>
              <TableHead className="h-8 w-[70px] text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Status</TableHead>
              <TableHead className="h-9 w-[36px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {euIsLoading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i} className="border-border/40">
                  <TableCell><Skeleton className="h-3 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-3 w-20" /></TableCell>
                  <TableCell><Skeleton className="h-5 w-14 rounded-md" /></TableCell>
                  <TableCell><Skeleton className="ml-auto h-3 w-8" /></TableCell>
                  <TableCell><Skeleton className="ml-auto h-3 w-10" /></TableCell>
                  <TableCell><Skeleton className="ml-auto h-3 w-10" /></TableCell>
                  <TableCell><Skeleton className="h-3 w-12" /></TableCell>
                  <TableCell><Skeleton className="h-5 w-12 rounded-md" /></TableCell>
                  <TableCell><Skeleton className="size-6 rounded-md" /></TableCell>
                </TableRow>
              ))
            ) : users.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="h-56 p-6 text-center">
                  <div className="mx-auto max-w-sm">
                    <p className="text-xs font-medium">{euSearch || euRatePlanFilter !== "all" || euStatusFilter !== "all" ? "No matching customers" : "No customers yet"}</p>
                    <p className="mt-2 text-[10px] leading-5 text-muted-foreground">
                      {euSearch || euRatePlanFilter !== "all" || euStatusFilter !== "all"
                        ? "Try changing your search or filters."
                        : <>Pass a stable customer identifier in the <code className="rounded bg-background/60 px-1 py-0.5 font-mono text-[9px] text-foreground">user</code> field of an AI request. Cencori will begin metering automatically.</>}
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              users.map((user) => (
                <Fragment key={user.id}>
                  <TableRow className="cursor-pointer hover:bg-muted/50" onClick={() => setExpandedRow(expandedRow === user.id ? null : user.id)}>
                    <TableCell className="text-xs font-mono truncate max-w-[140px]">{user.external_id}</TableCell>
                    <TableCell className="text-xs truncate max-w-[130px]">
                      {user.display_name || <span className="text-muted-foreground">--</span>}
                    </TableCell>
                    <TableCell>
                      {user.rate_plan_name ? (
                        <Badge variant="secondary" className="h-5 text-[10px] font-medium bg-blue-500/10 text-blue-500">{user.rate_plan_name}</Badge>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">None</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-right tabular-nums">{fmtNum(user.requests_30d)}</TableCell>
                    <TableCell className="text-xs text-right tabular-nums">{formatTokens(user.tokens_30d)}</TableCell>
                    <TableCell className="text-xs text-right tabular-nums">{formatCurrency(user.cost_30d)}</TableCell>
                    <TableCell className="text-[11px] text-muted-foreground">{formatRelativeTime(user.last_seen_at)}</TableCell>
                    <TableCell>
                      <Badge variant="secondary" className={`h-5 text-[10px] font-medium ${user.status === "active" ? "bg-emerald-500/10 text-emerald-500" : "bg-red-500/10 text-red-500"}`}>
                        {user.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                          <Button variant="ghost" size="icon" className="h-7 w-7"><MoreHorizontal className="h-3.5 w-3.5" /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {user.status === "active" ? (
                            <DropdownMenuItem className="text-xs text-red-500" onClick={(e) => { e.stopPropagation(); toggleStatusMutation.mutate({ userId: user.id, newStatus: "blocked" }); }}>
                              <ShieldBan className="h-3.5 w-3.5 mr-2" /> Block user
                            </DropdownMenuItem>
                          ) : (
                            <DropdownMenuItem className="text-xs text-emerald-500" onClick={(e) => { e.stopPropagation(); toggleStatusMutation.mutate({ userId: user.id, newStatus: "active" }); }}>
                              <ShieldCheck className="h-3.5 w-3.5 mr-2" /> Unblock user
                            </DropdownMenuItem>
                          )}
                          {ratePlansList.length > 0 && (
                            <>
                              <DropdownMenuItem className="text-xs" onClick={(e) => { e.stopPropagation(); assignPlanMutation.mutate({ userId: user.id, ratePlanId: null }); }}>
                                Remove plan
                              </DropdownMenuItem>
                              {ratePlansList.map((plan) => (
                                <DropdownMenuItem key={plan.id} className="text-xs" onClick={(e) => { e.stopPropagation(); assignPlanMutation.mutate({ userId: user.id, ratePlanId: plan.id }); }}>
                                  Assign: {plan.name}
                                </DropdownMenuItem>
                              ))}
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>

                  {expandedRow === user.id && (
                    <TableRow key={`${user.id}-detail`}>
                      <TableCell colSpan={9} className="bg-muted/20 p-0">
                        <div className="px-5 py-4 space-y-4">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-medium">Quick actions:</span>
                            {user.status === "active" ? (
                              <Button variant="outline" className="h-7 text-xs text-red-500 border-red-500/20"
                                onClick={() => toggleStatusMutation.mutate({ userId: user.id, newStatus: "blocked" })}>
                                <ShieldBan className="h-3 w-3 mr-1" /> Block
                              </Button>
                            ) : (
                              <Button variant="outline" className="h-7 text-xs text-emerald-500 border-emerald-500/20"
                                onClick={() => toggleStatusMutation.mutate({ userId: user.id, newStatus: "active" })}>
                                <ShieldCheck className="h-3 w-3 mr-1" /> Unblock
                              </Button>
                            )}
                            {ratePlansList.length > 0 && (
                              <Select value={user.rate_plan_id || "none"}
                                onValueChange={(v) => assignPlanMutation.mutate({ userId: user.id, ratePlanId: v === "none" ? null : v })}>
                                <SelectTrigger className="w-[130px] h-7 text-xs"><SelectValue placeholder="Assign plan" /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="none" className="text-xs">No plan</SelectItem>
                                  {ratePlansList.map((plan) => (
                                    <SelectItem key={plan.id} value={plan.id} className="text-xs">{plan.name}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </div>
                          <div>
                            <span className="text-[11px] text-muted-foreground">Daily usage (last 7 days)</span>
                            {dailyUsage ? (
                              <div className="mt-1.5 rounded-lg border border-border/40 overflow-hidden">
                                <Table>
                                  <TableHeader>
                                    <TableRow>
                                      <TableHead className="text-[10px] h-7">Date</TableHead>
                                      <TableHead className="text-[10px] h-7 text-right">Requests</TableHead>
                                      <TableHead className="text-[10px] h-7 text-right">Tokens</TableHead>
                                      <TableHead className="text-[10px] h-7 text-right">Cost</TableHead>
                                    </TableRow>
                                  </TableHeader>
                                  <TableBody>
                                    {dailyUsage.map((day) => (
                                      <TableRow key={day.date}>
                                        <TableCell className="text-[11px] font-mono py-1.5">{day.date}</TableCell>
                                        <TableCell className="text-[11px] text-right tabular-nums py-1.5">{fmtNum(day.requests)}</TableCell>
                                        <TableCell className="text-[11px] text-right tabular-nums py-1.5">{formatTokens(day.tokens)}</TableCell>
                                        <TableCell className="text-[11px] text-right tabular-nums py-1.5">{formatCurrency(day.cost)}</TableCell>
                                      </TableRow>
                                    ))}
                                  </TableBody>
                                </Table>
                              </div>
                            ) : (
                              <div className="mt-1.5 h-16 bg-secondary animate-pulse rounded-lg" />
                            )}
                          </div>
                          {user.metadata && Object.keys(user.metadata).length > 0 && (
                            <div>
                              <span className="text-[11px] text-muted-foreground">Metadata</span>
                              <pre className="mt-1.5 text-[11px] font-mono bg-background border border-border/40 rounded-lg p-3 overflow-x-auto max-h-[200px]">
                                {JSON.stringify(user.metadata, null, 2)}
                              </pre>
                            </div>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))
            )}
          </TableBody>
        </Table>
      </div>

        <footer className="flex min-h-12 items-center justify-between gap-3 border-t border-border/40 px-4 py-2">
          {euIsLoading ? (
            <Skeleton className="h-3 w-20" />
          ) : (
            <p className="text-[10px] tabular-nums text-muted-foreground">
              {pagination ? `${fmtNum(pagination.total)} ${pagination.total === 1 ? "customer" : "customers"}` : "0 customers"}
            </p>
          )}

          {pagination && pagination.total_pages > 1 && (
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon" className="size-7" disabled={euPage <= 1} onClick={() => setEuPage(euPage - 1)} aria-label="Previous customers">
                <ChevronLeft className="size-3.5" />
              </Button>
              <span className="min-w-16 text-center text-[9px] tabular-nums text-muted-foreground">{euPage} / {pagination.total_pages}</span>
              <Button variant="ghost" size="icon" className="size-7" disabled={euPage >= pagination.total_pages} onClick={() => setEuPage(euPage + 1)} aria-label="Next customers">
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
          )}
        </footer>
      </section>
    </div>
  );
}
