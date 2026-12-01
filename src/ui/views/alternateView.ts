import { type PropType, defineComponent } from 'vue';
import type { CaseState } from '../../state.ts';
import {
  type AllUser,
  type AlternateView,
  type BlockActionData,
  type CaseAction,
  type CaseActions,
  type CaseReport,
  type FeedbackDialog,
  ParsedArchiveNotice,
  type SubmitFormActions,
  type UserRow,
} from '../../types';
import { spiHelperSettings } from '../../options';
import { VueMessage, dismissMessage, messages } from '../messages.ts';
import { cdxIconAdd, cdxIconFeedback, cdxIconPushPin } from '@wikimedia/codex-icons';
import { OpState, finishOp, getOpState, isOpRunning, startOp } from '../../operations.ts';
import { UpdateUserAllUserData } from './userLookup.ts';
import {
  generateUserRow,
  getDefaultUserRow,
  updateUserBlockDataSettings,
} from '../utils.ts';
import { spiHelperFileAndAct } from '../../caseActions.ts';
import { type SpiPageContext, context, setContext } from '../../context.ts';
import { setupBlockActionData, spiHelperNormalizeUsername } from '../../utils.ts';
import { spiHelperParseArchiveNotice } from '../../archivenotice.ts';
import { spiHelperGetCategoryMembers, spiHelperGetPageText } from '../../api.ts';
import { addSectionButtons, getTopLevelSectionIds, scrollToForm } from '../dom.ts';
import {
  applyFetchedUsers,
  ensureUsersFetched,
  getInitialCaseReport,
  getSockEntries,
  prefetchSockRows,
} from './top/utils';
import { MODE, VERSION } from '../../constants';

interface Data {
  open: boolean;
  openHandler: ((e: Event) => void) | null;
  sectionClickCleanup: (() => void) | null;
  beforeUnloadHandler: ((e: Event) => void) | null;
  caseLoaded: boolean;
  caseLoading: boolean;
  accountsLoading: boolean;
  targetCase: string;
  blockData: BlockActionData;
  report: CaseAction<CaseReport>;
  accounts: UserRow[];
  actionsRunning: boolean;
  filingViewOpen: boolean;
  unpinned: boolean;
  messages: VueMessage[];
  cdxIconAdd: typeof cdxIconAdd;
  cdxIconFeedback: typeof cdxIconFeedback;
  cdxIconPushPin: typeof cdxIconPushPin;
}

const SPI_CASE_REGEX = /\[\[(?:Wikipedia|WP):(?:Sockpuppet investigations|SPI)\/([^\]]+)/i;

export const AlternateViewComponent = defineComponent({
  props: {
    state: { type: Object as PropType<CaseState>, required: true },
    feedbackDialog: { type: Object as PropType<FeedbackDialog>, required: true },
    openButton: { type: Object as PropType<HTMLElement>, required: true },
    defaultCase: { type: String, required: false, default: '' },
    view: { type: String as PropType<AlternateView>, required: true },
  },
  data(): Data {
    return {
      open: false,
      openHandler: null,
      sectionClickCleanup: null,
      beforeUnloadHandler: null,
      caseLoaded: false,
      caseLoading: false,
      accountsLoading: false,
      targetCase: this.defaultCase,
      blockData: setupBlockActionData(),
      report: {
        enabled: false,
        data: getInitialCaseReport(),
      },
      accounts: [],
      actionsRunning: false,
      filingViewOpen: false,
      unpinned: !spiHelperSettings.interface.pinned,
      messages,
      cdxIconAdd,
      cdxIconFeedback,
      cdxIconPushPin,
    };
  },
  computed: {
    mountPoint() {
      return (this.$el as HTMLElement).parentElement;
    },
    pageName() {
      return `Wikipedia:Sockpuppet investigations/${this.targetCase}`;
    },
    // What submit-form takes. This view has no case text, so it can only block and file
    caseActions(): SubmitFormActions & Pick<CaseActions, 'block'> {
      return {
        block: {
          enabled: true,
          data: this.blockData,
        },
        file: this.report,
      };
    },
  },
  watch: {
    unpinned(newVal) {
      if (!this.mountPoint) {
        console.error('AlternateView unpinned: Could not find mountPoint');
        return;
      }
      if (newVal) {
        this.mountPoint.classList.add('unpinned');
      }
      else {
        this.mountPoint.classList.remove('unpinned');
      }
      spiHelperSettings.interface.pinned = !newVal;
    },
  },
  mounted() {
    // Access the parent mount element
    if (!this.mountPoint) {
      console.error('AlternateViewComponent mounted: Could not find mountPoint');
      return;
    }
    if (this.unpinned) {
      this.mountPoint.classList.add('unpinned');
    }
    else {
      this.mountPoint.classList.remove('unpinned');
    }

    this.beforeUnloadHandler = (e) => {
      const opState = getOpState('alternateActions');
      // If we have the form open, and we haven't completed successfully, warn the user
      if (opState !== OpState.Success) {
        e.preventDefault();
      }
    };

    this.openHandler = () => {
      this.setOpen(!this.open);
    };
    this.openButton.addEventListener('click', this.openHandler);

    if (this.view === 'wpspam') {
      this.sectionClickCleanup = addSectionButtons(getTopLevelSectionIds(), (sectionId) => {
        void this.openSpamSection(sectionId);
        // The form only renders once open, so wait for it before scrolling
        void this.$nextTick(() => {
          scrollToForm(this.mountPoint, this.unpinned);
        });
      });
    }
  },
  beforeUnmount() {
    if (this.openHandler) {
      this.openButton.removeEventListener('click', this.openHandler);
    }
    if (this.beforeUnloadHandler) {
      window.removeEventListener('beforeunload', this.beforeUnloadHandler);
    }
    this.sectionClickCleanup?.();
    this.sectionClickCleanup = null;
  },
  methods: {
    dismissMessage,
    loadedCase(): SpiPageContext | undefined {
      return this.caseLoaded ? context : undefined;
    },
    setOpen(open: boolean) {
      this.open = open;
      if (open) {
        mw.track('stats.mediawiki_gadget_spihelper_total', 1, { action: 'open', type: 'alternate', view: this.view });
        if (!this.caseLoaded) {
          switch (this.view) {
            case 'category':
              void this.initialiseCategoryView();
              break;
            case 'checkuser':
              void this.initialiseCheckUserView();
              break;
            case 'si':
              void this.initialiseSIView();
              break;
            case 'wpspam':
              break;
          }
        }
      }
      if (this.beforeUnloadHandler) {
        if (open) {
          window.addEventListener('beforeunload', this.beforeUnloadHandler);
        }
        else {
          window.removeEventListener('beforeunload', this.beforeUnloadHandler);
        }
      }
    },
    onReportSaved(report: CaseReport) {
      this.report = {
        enabled: true,
        data: report,
      };
    },
    discardReport() {
      this.report = {
        enabled: false,
        data: getInitialCaseReport(),
      };
    },
    // Keep the filing table in sync with the block table
    async onReportAccountAdded(username: string) {
      const row = updateUserBlockDataSettings({
        userRow: generateUserRow(username, this.state),
        defaultBlock: false,
        crosswiki: this.state.archiveNotice?.crosswiki ?? false,
      });
      const added = new Set(this.massAddUserRows([row]).map(r => r.username));
      await ensureUsersFetched(added, this.blockData.fetchedUsers, this.loadedCase());
      applyFetchedUsers({
        accounts: this.accounts,
        usernames: added,
        blockData: this.blockData,
        state: this.state,
      });
    },
    handleUserSelected(data: AllUser, rowId: string) {
      const userRow = this.accounts.find(r => r.id === rowId);
      if (!userRow) {
        return;
      }
      if (data.blockid !== undefined
        && !this.blockData.userBlocks.has(userRow.username)) {
        const ABAO = mw.util.isIPAddress(data.name) ? data.blockanononly : data.blockautoblocking;
        this.blockData.userBlocks.set(userRow.username, {
          username: userRow.username,
          duration: data.blockexpiry ?? '',
          abao: ABAO ?? false,
          acb: data.blocknocreate ?? false,
          ntp: data.blockowntalk ?? false,
          nem: data.blockemail ?? false,
          reason: '',
        });
      }
      UpdateUserAllUserData(data, userRow);
    },
    handleAddRow(row?: UserRow) {
      row ??= getDefaultUserRow(this.state.archiveNotice);
      this.accounts.push(row);
    },
    handleRemoveRows(rowIds: string[]) {
      this.accounts = this.accounts.filter(row => !rowIds.includes(row.id));
    },
    async handleFetchRows() {
      let clipboardText: string;
      try {
        clipboardText = await navigator.clipboard.readText();
      }
      catch (err) {
        console.error('handleFetchRows failed to read clipboard:', err);
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          new VueMessage({ type: 'warning', content: 'Failed to read clipboard. You may need to press \'paste\' in the confirmation popup' }).show();
        }
        return;
      }
      const [likelySocks, possibleSocks] = getSockEntries({
        text: clipboardText,
        fullSearch: false,
        state: this.state,
      });
      const likelyUsers = new Set(likelySocks.map(sock => sock.username));
      const newRows = [...likelySocks, ...possibleSocks].map(sock => updateUserBlockDataSettings({
        userRow: sock,
        defaultBlock: likelyUsers.has(sock.username),
        crosswiki: this.state.archiveNotice?.crosswiki ?? false,
      }));
      const added = new Set(this.massAddUserRows(newRows).map(row => row.username));

      await ensureUsersFetched(added, this.blockData.fetchedUsers, this.loadedCase());
      applyFetchedUsers({
        accounts: this.accounts,
        usernames: added,
        blockData: this.blockData,
        state: this.state,
      });
    },
    massAddUserRows(newRows: UserRow[]) {
      const existingUsernames = new Set(this.accounts.map(s => s.username));
      const filteredRows = newRows.filter(newRow => !existingUsernames.has(newRow.username));
      filteredRows.forEach((newRow) => {
        this.handleAddRow(newRow);
      });
      return filteredRows;
    },
    async loadCase(addRow: boolean) {
      this.caseLoading = true;

      try {
        // Set context
        setContext(this.pageName, 'alternate');
        if (this.targetCase) {
          // The lookups need only the username, so they run alongside the archive notice
          // rather than behind it, even though the row's defaults come from that notice
          const [archiveNoticeResult] = await Promise.all([
            spiHelperParseArchiveNotice({ page: this.pageName, state: this.state }),
            ensureUsersFetched(
              addRow ? new Set([this.targetCase]) : new Set<string>(),
              this.blockData.fetchedUsers,
              context,
            ),
          ]);
          context.valid = archiveNoticeResult !== null;
          if (archiveNoticeResult === null) {
            // No archive notice was found, initialise default
            this.state.archiveNotice = new ParsedArchiveNotice({ username: this.targetCase });
          }
          else {
            this.state.archiveNotice = archiveNoticeResult;
          }

          if (addRow) {
            const [userRow] = await prefetchSockRows({
              likelySocks: [generateUserRow(this.targetCase, this.state)],
              possibleSocks: [],
              blockData: this.blockData,
              state: this.state,
              spiCase: context,
            });
            if (userRow) {
              // Add or replace, since the case target belongs at the top
              const oldIndex = this.accounts.findIndex(user => user.username === userRow.username);
              if (oldIndex === -1) {
                this.accounts.splice(0, 0, userRow);
              }
              else {
                this.accounts.splice(oldIndex, 1, userRow);
              }
            }
          }
        }
        else {
          context.valid = false;
        }
        this.blockData.master = spiHelperNormalizeUsername(this.targetCase);

        this.caseLoaded = true;
      }
      finally {
        this.caseLoading = false;
      }
    },
    async onSubmitActions() {
      if (isOpRunning('alternateActions')) {
        return;
      }
      mw.track('stats.mediawiki_gadget_spihelper_total', 1, { action: 'submit', type: 'alternate' });
      startOp('alternateActions');
      this.actionsRunning = true;
      try {
        const filedRevId = await spiHelperFileAndAct({
          caseName: context.userName,
          report: this.report,
          block: this.caseActions.block,
          accounts: this.accounts,
        });
        // Otherwise submitting again would file the same report twice. A report that failed
        // to save is kept, so it can be retried
        if (filedRevId !== null) {
          mw.track('stats.mediawiki_gadget_spihelper_total', 1, {
            action: 'file', type: 'alternate', view: this.view,
          });
          this.discardReport();
        }
        finishOp('alternateActions', OpState.Success);
      }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        new VueMessage({
          type: 'error',
          content: `Actions stopped: ${message}. Reload and try again. If the issue persists, file a bug report`,
        }).show();
        finishOp('alternateActions', OpState.Failed);
      }
      finally {
        this.blockData.fetchedUsers.clear();
        this.actionsRunning = false;
      }
    },
    async initialiseCategoryView() {
      if (this.defaultCase === '' || this.caseLoading || this.caseLoaded) {
        return;
      }

      const [, suspectedMembers, confirmedMembers] = await Promise.all([
        this.loadCase(false),
        spiHelperGetCategoryMembers(`Category:Suspected Wikipedia sockpuppets of ${this.targetCase}`),
        spiHelperGetCategoryMembers(`Category:Wikipedia sockpuppets of ${this.targetCase}`),
      ]);

      const BuildUserRow = (member: string, likely: boolean): UserRow => {
        const userRow = { ...generateUserRow(member.replace('User:', ''), this.state) };
        userRow.block.block = likely;
        return userRow;
      };
      const likelySocks = [...confirmedMembers, `User:${this.targetCase}`].map(
        member => BuildUserRow(member, true),
      );
      const possibleSocks = suspectedMembers.map(
        member => BuildUserRow(member, false),
      );
      // loadCase has already cleared caseLoading, so without this the form sits there
      // looking finished while the account lookups are still in flight
      this.accountsLoading = true;
      try {
        const allRows = await prefetchSockRows({
          likelySocks,
          possibleSocks,
          blockData: this.blockData,
          state: this.state,
          spiCase: this.loadedCase(),
        });
        this.massAddUserRows(allRows);
      }
      finally {
        this.accountsLoading = false;
      }
    },
    async initialiseCheckUserView() {
      // First check for SPI in reason box. If not found, fallback to search target
      const $reasonSearchOrigin: JQuery = $('form#checkuserform', document);
      const searchReason = $('#checkreason input', $reasonSearchOrigin).val();

      const caseName = typeof searchReason === 'string'
        ? SPI_CASE_REGEX.exec(searchReason)?.[1]
        : undefined;
      const searchTarget = $('#checktarget input', $reasonSearchOrigin).val();
      if (caseName) {
        this.targetCase = caseName;
      }
      else if (typeof searchTarget === 'string' && !mw.util.isIPAddress(searchTarget, true)) {
        this.targetCase = searchTarget;
      }

      const $userSearchOrigin: JQuery<Element> | JQuery<Document> = $('table.mw-checkuser-helper-table', document);
      const sockList = $userSearchOrigin.find('td a.mw-userlink > bdi');
      await this.populateUserRows(sockList, false);
    },
    async initialiseSIView() {
      const $searchOrigin: JQuery<Element> | JQuery<Document> = $('ul.mw-checkuser-suggestedinvestigations-users', document);
      const sockList = $searchOrigin.find('li a.mw-userlink > bdi');
      await this.populateUserRows(sockList, true);
    },
    async openSpamSection(sectionId: number) {
      if (!this.open) {
        this.setOpen(true);
      }
      if (this.accountsLoading) {
        return;
      }
      this.accountsLoading = true;
      try {
        const [sectionText] = await Promise.all([
          spiHelperGetPageText(mw.config.get('wgPageName'), false, sectionId),
          this.caseLoaded ? null : this.loadCase(false),
        ]);
        if (!sectionText) {
          new VueMessage({ type: 'error', content: 'Could not read the section' }).show();
          return;
        }
        const [likelySocks, possibleSocks] = getSockEntries({
          text: sectionText, fullSearch: false, state: this.state,
        });
        if (likelySocks.length + possibleSocks.length === 0) {
          new VueMessage({ type: 'warning', content: 'No accounts are listed in the section' }).show();
        }
        this.accounts = await prefetchSockRows({
          likelySocks,
          possibleSocks,
          blockData: this.blockData,
          state: this.state,
          spiCase: this.loadedCase(),
        });
      }
      finally {
        this.accountsLoading = false;
      }
    },
    async populateUserRows(sockElementList: JQuery<Element>, preselectIPs: boolean) {
      const allSocks: UserRow[] = [];
      const allUsernames = new Set<string>();
      for (const entryElement of sockElementList) {
        const username = spiHelperNormalizeUsername($(entryElement).text());
        if (allUsernames.has(username)) {
          continue;
        }
        allSocks.push(generateUserRow(username, this.state));
        allUsernames.add(username);
      }
      const firstAccount = allSocks.find(row => !mw.util.isIPAddress(row.username, true));
      if (!this.targetCase && firstAccount) {
        this.targetCase = firstAccount.username;
      }
      this.accountsLoading = true;
      try {
        const isPossible = (row: UserRow) =>
          !preselectIPs && mw.util.isIPAddress(row.username, true);
        const allRows = await prefetchSockRows({
          likelySocks: allSocks.filter(row => !isPossible(row)),
          possibleSocks: allSocks.filter(isPossible),
          blockData: this.blockData,
          state: this.state,
          spiCase: this.loadedCase(),
        });
        this.massAddUserRows(allRows);
      }
      finally {
        this.accountsLoading = false;
      }
    },
    launchFeedback() {
      const viewPretty = this.view.charAt(0).toUpperCase() + this.view.slice(1);
      this.feedbackDialog.launch({
        subject: `Feedback from ${mw.config.get('wgUserName')}`,
        message: `${viewPretty} form v${VERSION}-${MODE}`,
      });
    },
  },
  template: `
    <div id="spiHelper-alternateView" class="spiHelper-mainCard" v-if="open"
         @keydown.ctrl.enter.capture.prevent="$refs.submitForm?.onSubmit?.()">
      <div id="spiHelper-alternateView-Header" class="spiHelper-mainCard-Header">
        <div class="header-buttons">
          <cdx-button aria-label="File new report"
                      v-tooltip="blockData.master ? 'File new report' : 'Load a case to file a report on it'"
                      weight="quiet" :disabled="!caseLoaded || !blockData.master"
                      @click="filingViewOpen = true">
            <cdx-icon :icon="cdxIconAdd" />
          </cdx-button>
          <cdx-button aria-label="Give feedback" v-tooltip="'Give feedback'" weight="quiet" @click="launchFeedback">
            <cdx-icon :icon="cdxIconFeedback" />
          </cdx-button>
          <cdx-button :action="unpinned ? 'default': 'progressive'" aria-label="Toggle pin"
                      v-tooltip="unpinned ? 'Pin form' : 'Unpin form'"
                      weight="quiet" @click="unpinned = !unpinned">
            <cdx-icon :icon="cdxIconPushPin" />
          </cdx-button>
        </div>
      </div>
      <div id="spiHelper-CaseLoader">
        <page-lookup v-model="targetCase"
                     :namespace="4" prefix="Sockpuppet investigations/"
                     placeholder="Case" label="Case title" description="Optional but recommended" />
        <div style="display: flex; gap: 10px;">
          <cdx-button weight="primary" action="progressive" :disabled="caseLoading" @click="loadCase(true)">
            Load
          </cdx-button>
          <cdx-progress-indicator v-if="caseLoading">Loading case</cdx-progress-indicator>
          <cdx-progress-indicator v-else-if="accountsLoading">Loading accounts</cdx-progress-indicator>
        </div>
      </div>
      <div id="spiHelper-alternateView-Content" v-if="caseLoaded">
        <div>
          <h4>Link</h4>
          <link-action :case-name="targetCase" :accounts="accounts" @user-selected="handleUserSelected"
                       @remove-rows="handleRemoveRows" @add-row="handleAddRow" />
        </div>
        <div>
          <h4>Block</h4>
          <block-action :enabled="true" fetch-type="clipboard"
                        :accounts="accounts" v-model:block-options="blockData.options"
                        :user-locks="blockData.userLocks"
                        :user-global-blocks="blockData.userGlobalBlocks"
                        :user-blocks="blockData.userBlocks"
                        :default-master="blockData.master"
                        @user-selected="handleUserSelected" @fetch-rows="handleFetchRows"
                        @remove-rows="handleRemoveRows" @add-row="handleAddRow" />
        </div>
      </div>
      <filing-view v-model:open="filingViewOpen" :report="report" :accounts="accounts"
                   :master="blockData.master" :blocked="blockData.userBlocks"
                   @save="onReportSaved" @add-account="onReportAccountAdded" />
      <pending-report v-if="caseLoaded && report.enabled" :report="report.data" :master="blockData.master"
                      @edit="filingViewOpen = true" @discard="discardReport" />
      <div v-if="caseLoaded">
        <submit-form :accounts="accounts"
                     v-model:lock-comment="blockData.lockcomment"
                     v-model:skipCUVerifyUsers="blockData.skipCUVerifyUsers"
                     :case-actions="caseActions" :state="state"
                     :all-disabled="false" :action-name="'alternateActions'" :check-conflict="false"
                     @on-submit="onSubmitActions" ref="submitForm" />
      </div>
      <cdx-progress-bar v-if="actionsRunning" aria-label="Actions in progress" style="margin-top: 20px;" />
      <div class="spiHelper-messageRow">
        <cdx-message v-for="message in messages" :key="message.id" :type="message.type" :fade-in="true"
                     :allow-user-dismiss="true" @user-dismissed="dismissMessage(message.id)">
          <span v-if="message.isHtml" v-html="message.content" />
          <span v-else>
            {{ message.content }}
          </span>
        </cdx-message>
      </div>
    </div>
  `,
});
