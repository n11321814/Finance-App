// The connector's tools. None of them return anything stored in the app:
// adding tools only reply "queued", "already sent" or why it was refused,
// and the two list tools return names only.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import {
    LIMITS, brisbaneToday, utcDayId, checkShift, checkExpense, checkRateChange,
    checkShiftChange, checkEvent, checkSleep, fingerprint, logData, logText
} from './entries.js';
import { FirestoreError } from './firestore.js';

const ADD_TOOLS = {
    add_shift: checkShift,
    change_shift: checkShiftChange,
    add_expense: checkExpense,
    add_home_loan_rate_change: checkRateChange,
    add_calendar_entry: checkEvent,
    set_sleep: checkSleep
};
const LISTS = { list_jobs: 'jobs', list_expense_categories: 'categories', list_calendar_categories: 'calCategories' };

const QUEUED = 'Queued. It will show in the app under "From Claude" for the user to approve or reject.';

// Run one tool call: check it, then count, log and (maybe) queue it in one
// write. Retries if two calls race for the same counter.
export async function runTool(fs, config, tool, input, now = new Date()) {
    const isAdd = tool in ADD_TOOLS;
    const today = brisbaneToday(now);

    let outcome;   // { result, reason, text, isError, entry?, fp? }
    if (!isAdd) {
        const names = config[LISTS[tool]] || [];
        outcome = { result: 'ok', reason: '', text: names.length ? names.join('\n') : '(none set up yet)' };
    } else if (config.enabled !== true) {
        outcome = { result: 'off', reason: 'Switched off in the app', isError: true,
            text: 'The connector is switched off in the app, so nothing was added.' };
    } else {
        const checked = ADD_TOOLS[tool](input || {}, config, today);
        if (checked.error) {
            outcome = { result: 'rejected', reason: checked.error, isError: true, text: `Not added: ${checked.error}` };
        } else {
            outcome = { result: 'queued', reason: '', text: QUEUED, entry: checked.entry, fp: await fingerprint(checked.key) };
        }
    }

    for (let attempt = 0; attempt < 4; attempt++) {
        const day = utcDayId(now);
        const usage = await fs.get(`usage/${day}`);
        const requests = usage?.requests || 0, entries = usage?.entries || 0;
        if (requests >= LIMITS.requestsPerDay) {
            return { text: 'Daily limit reached. Try again tomorrow.', isError: true };
        }
        let o = outcome;
        if (o.result === 'queued') {
            if (await fs.get(`seen/${o.fp}`)) {
                o = { result: 'duplicate', reason: 'Already sent', text: 'Already sent before, so it was ignored.' };
            } else if (entries >= LIMITS.entriesPerDay) {
                o = { result: 'limit', reason: `More than ${LIMITS.entriesPerDay} entries today`, isError: true,
                    text: `Daily limit of ${LIMITS.entriesPerDay} entries reached. Nothing was added.` };
            }
        }
        const addEntry = o.result === 'queued';
        const r = requests + 1, e = entries + (addEntry ? 1 : 0);
        const writes = [
            fs.usageWrite(day, usage, addEntry),
            fs.createWrite(`log/${day}_r${r}`, {
                tool, result: o.result, reason: logText(o.reason), data: logData(input)
            })
        ];
        if (addEntry) {
            const id = `${day}_e${e}`;
            writes.push(fs.createWrite(`pending/${id}`, { ...o.entry, fp: o.fp, status: 'pending' }));
            writes.push(fs.createWrite(`seen/${o.fp}`, { entry: id }));
        }
        try {
            await fs.commit(writes);
            return { text: o.text, isError: !!o.isError };
        } catch (err) {
            // Someone else took this number, or the day rolled over: go again
            if (err instanceof FirestoreError && ['FAILED_PRECONDITION', 'ABORTED', 'ALREADY_EXISTS', 'PERMISSION_DENIED'].includes(err.code) && attempt < 3) {
                now = new Date();
                continue;
            }
            throw err;
        }
    }
    throw new Error('Could not save after several tries');
}

const source = z.string().max(120).optional()
    .describe('Where this came from, e.g. "Deputy roster email, 18 Dec". No account numbers.');

// Build a fresh MCP server for one request (the connector keeps no sessions)
export function buildServer(getContext) {
    const server = new McpServer({ name: 'finance-connector', version: '1.0.0' }, {
        instructions: 'Adds entries to the user\'s finance app. Every entry waits for the user to approve it in the app. ' +
            'Nothing can be read back, so never guess totals. Use list_jobs, list_expense_categories and list_calendar_categories for valid names.'
    });
    const writeOnly = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

    async function call(tool, input) {
        try {
            const { fs, config } = await getContext();
            const out = await runTool(fs, config, tool, input);
            return { content: [{ type: 'text', text: out.text }], isError: out.isError };
        } catch (err) {
            console.error('tool failed', tool, err?.code || err?.message);
            return { content: [{ type: 'text', text: 'The connector could not save that right now. Try again later.' }], isError: true };
        }
    }

    server.registerTool('list_jobs', {
        title: 'List job names',
        description: 'The names of the user\'s jobs, for add_shift. Returns names only.',
        inputSchema: {},
        annotations: { ...writeOnly, readOnlyHint: true }
    }, () => call('list_jobs', {}));

    server.registerTool('list_expense_categories', {
        title: 'List expense categories',
        description: 'The user\'s expense category names, for add_expense. Returns names only.',
        inputSchema: {},
        annotations: { ...writeOnly, readOnlyHint: true }
    }, () => call('list_expense_categories', {}));

    const time = (what) => z.string().max(5).describe(`${what}, 24-hour HH:MM`);

    server.registerTool('list_calendar_categories', {
        title: 'List calendar categories',
        description: 'The user\'s calendar category names, for add_calendar_entry. Returns names only.',
        inputSchema: {},
        annotations: { ...writeOnly, readOnlyHint: true }
    }, () => call('list_calendar_categories', {}));

    server.registerTool('add_shift', {
        title: 'Add a shift',
        description: 'Add a shift the user worked (or is rostered for) at one of their jobs, e.g. from a roster or timesheet email. ' +
            'With start and end times it also goes on the user\'s calendar. Waits for the user\'s approval. Sending the same shift again is ignored.',
        inputSchema: {
            job: z.string().max(40).describe('One of the names from list_jobs'),
            date: z.string().max(10).describe('Day the shift starts, YYYY-MM-DD'),
            hours: z.number().describe(`Paid hours, ${LIMITS.hoursMin} to ${LIMITS.hoursMax}`),
            start: time('Start time').optional(),
            end: time('End time (a time after midnight such as 00:30 means the shift runs past midnight)').optional(),
            public_holiday: z.boolean().optional().describe('True if worked on a public holiday'),
            note: z.string().max(100).optional().describe('Optional short note'),
            source
        },
        annotations: writeOnly
    }, (args) => call('add_shift', args));

    server.registerTool('change_shift', {
        title: 'Change or remove a shift',
        description: 'When a roster email says a shift was changed or removed. job and date identify the shift that add_shift sent earlier. ' +
            'For a change give the new start and end (and paid hours if known). For a removal set removed to true. Waits for the user\'s approval.',
        inputSchema: {
            job: z.string().max(40).describe('One of the names from list_jobs'),
            date: z.string().max(10).describe('Day of the shift, YYYY-MM-DD'),
            removed: z.boolean().optional().describe('True if the shift was removed or cancelled'),
            start: time('New start time').optional(),
            end: time('New end time').optional(),
            hours: z.number().optional().describe('New paid hours, if known'),
            source
        },
        annotations: writeOnly
    }, (args) => call('change_shift', args));

    server.registerTool('add_calendar_entry', {
        title: 'Add a calendar entry',
        description: 'Add something to the user\'s calendar, e.g. a booking or appointment from an email. Not for shifts (use add_shift). ' +
            'Waits for the user\'s approval. Sending the same entry again is ignored.',
        inputSchema: {
            title: z.string().max(80).describe('Short title, e.g. "Dentist" or "Car service"'),
            date: z.string().max(10).describe('Day it starts, YYYY-MM-DD'),
            start: time('Start time'),
            end: time('End time'),
            category: z.string().max(40).optional().describe('One of the names from list_calendar_categories, or leave out'),
            source
        },
        annotations: writeOnly
    }, (args) => call('add_calendar_entry', args));

    server.registerTool('set_sleep', {
        title: 'Set sleep times',
        description: 'Set when the user gets up on a day (wake) and/or goes to bed that night (bed), following the sleep rules the user gave you. ' +
            'A bedtime before 04:00 counts as after midnight that night. Waits for the user\'s approval.',
        inputSchema: {
            date: z.string().max(10).describe('The day, YYYY-MM-DD'),
            wake: time('Get-up time that morning, 04:00 or later').optional(),
            bed: time('Bedtime that night').optional(),
            source
        },
        annotations: writeOnly
    }, (args) => call('set_sleep', args));

    server.registerTool('add_expense', {
        title: 'Add an expense',
        description: 'Add a bill, purchase or other expense, e.g. from an invoice, receipt or order email. ' +
            'Waits for the user\'s approval. Sending the same expense again is ignored.',
        inputSchema: {
            date: z.string().max(10).describe('Date of the bill or purchase, YYYY-MM-DD'),
            amount: z.number().describe(`Amount in AUD, more than 0 and up to ${LIMITS.amountMax}`),
            category: z.string().max(40).describe('One of the names from list_expense_categories'),
            description: z.string().max(100).describe('Short description, e.g. "NBN bill" or "Amazon: bed frame". No account or order numbers.'),
            split: z.boolean().optional().describe('True if shared 50/50 with the user\'s partner'),
            source
        },
        annotations: writeOnly
    }, (args) => call('add_expense', args));

    server.registerTool('add_home_loan_rate_change', {
        title: 'Add a home loan rate change',
        description: 'Record a new home loan interest rate from the lender\'s notice. Waits for the user\'s approval.',
        inputSchema: {
            date: z.string().max(10).describe('Date the new rate starts, YYYY-MM-DD'),
            rate: z.number().describe('New interest rate in percent, e.g. 5.79'),
            lender: z.string().max(60).describe('Lender name, e.g. "Macquarie"'),
            source
        },
        annotations: writeOnly
    }, (args) => call('add_home_loan_rate_change', args));

    return server;
}
