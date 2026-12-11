import type { MapDocument, MapLink, MapNode, MapNodeType } from "../../../src/design";
import { makeLinkId, makeNode, makeNodeId } from "./map-fixture";

/**
 * T5-03 一致性审查样例：三份结构真实、问题可解释的总图。
 *
 * 每个样例同时声明期望命中的问题 id；测试用「实际 - 期望」衡量误报。
 * 功能模块与用户界面是实例库中的独立实例，功能图/入口图只保存引用；
 * 命名重复刻意放在不同父级，避免与校验器的同父级重名规则混淆。
 */

export interface ReviewSample {
    id: string;
    title: string;
    document: MapDocument;
    expectedIssueIds: string[];
}

function fixedNodes(timestamp: string): Record<string, MapNode> {
    return {
        n_root: makeNode({
            id: "n_root",
            type: "project",
            name: "项目",
            parentId: null,
            order: 0,
            fixed: true,
            timestamp,
        }),
        n_func: makeNode({
            id: "n_func",
            type: "functionModel",
            name: "功能模型",
            parentId: "n_root",
            order: 0,
            fixed: true,
            timestamp,
        }),
        n_entry: makeNode({
            id: "n_entry",
            type: "entryModel",
            name: "入口模型",
            parentId: "n_root",
            order: 1,
            fixed: true,
            timestamp,
        }),
        n_db: makeNode({
            id: "n_db",
            type: "dbModel",
            name: "库表模型",
            parentId: "n_root",
            order: 2,
            fixed: true,
            timestamp,
        }),
        n_instances: makeNode({
            id: "n_instances",
            type: "instanceModel",
            name: "设计实例",
            parentId: "n_root",
            order: 3,
            fixed: true,
            timestamp,
        }),
    };
}

function makeSampleDocument(nodes: MapNode[], links: MapLink[] = []): MapDocument {
    const timestamp = "2026-12-03T00:00:00.000Z";
    return {
        schemaVersion: 3,
        revision: 0,
        rootId: "n_root",
        updatedAt: timestamp,
        nodes: {
            ...fixedNodes(timestamp),
            ...Object.fromEntries(nodes.map((node) => [node.id, node])),
        },
        links: Object.fromEntries(links.map((link) => [link.id, link])),
    };
}

function node(
    id: string,
    type: MapNodeType,
    name: string,
    parentId: string,
    order: number,
    props: Record<string, unknown> = {},
): MapNode {
    return makeNode({ id, type, name, parentId, order, props });
}

function moduleRef(id: string, name: string, parentId: string, instanceId: string, order: number): MapNode {
    return node(id, "functionModuleRef", name, parentId, order, { instanceId });
}

function uiRef(id: string, name: string, parentId: string, instanceId: string, order: number): MapNode {
    return node(id, "uiRef", name, parentId, order, { instanceId });
}

function link(id: string, type: MapLink["type"], from: string, to: string): MapLink {
    const timestamp = "2026-12-03T00:00:00.000Z";
    return {
        id,
        type,
        from,
        to,
        props: {},
        createdAt: timestamp,
        updatedAt: timestamp,
    };
}

function expected(category: string, ...nodeIds: string[]): string {
    return `${category}:${[...nodeIds].sort().join(",")}`;
}

function buildMobileShop(): ReviewSample {
    const gProduct = makeNodeId(1);
    const mProduct = makeNodeId(2);
    const uiProductList = makeNodeId(3);
    const uiProductDetail = makeNodeId(4);
    const gOrder = makeNodeId(7);
    const gOrderOnly = makeNodeId(16);
    const mOrder = makeNodeId(6);
    const mOrderAdmin = makeNodeId(8);
    const uiOrderList = makeNodeId(9);
    const dbMain = makeNodeId(11);
    const tProduct = makeNodeId(12);
    const tOrder = makeNodeId(13);
    const tPayment = makeNodeId(14);
    const refModuleProduct = makeNodeId(30);
    const refModuleOrder = makeNodeId(31);
    const refUiProduct = makeNodeId(32);
    const entryGroup = makeNodeId(33);
    const entryUiProduct = makeNodeId(34);
    const entryUiOrder = makeNodeId(35);

    const document = makeSampleDocument(
        [
            node(gProduct, "functionGroup", "商品", "n_func", 0),
            node(gOrder, "functionGroup", "订单", "n_func", 1),
            node(gOrderOnly, "functionGroup", "订单归档", "n_func", 2),
            moduleRef(refModuleProduct, "商品管理", gProduct, mProduct, 0),
            moduleRef(refModuleOrder, "订单管理", gOrder, mOrderAdmin, 0),
            uiRef(refUiProduct, "商品列表", gProduct, uiProductList, 1),
            node(mProduct, "functionModule", "商品管理", "n_instances", 0, { code: "ProductController" }),
            node(mOrder, "functionModule", "订单管理", "n_instances", 1, { code: "OrderLegacyController" }),
            node(mOrderAdmin, "functionModule", "订单管理", "n_instances", 2, { code: "OrderController" }),
            node(uiProductList, "ui", "商品列表", "n_instances", 3, { route: "/products" }),
            node(uiProductDetail, "ui", "商品详情", "n_instances", 4, { route: "/products/:id" }),
            node(uiOrderList, "ui", "订单列表", "n_instances", 5, { route: "/orders" }),
            node(entryGroup, "entryGroup", "移动商城", "n_entry", 0),
            uiRef(entryUiProduct, "商品列表", entryGroup, uiProductList, 0),
            uiRef(entryUiOrder, "订单列表", entryGroup, uiOrderList, 1),
            node(dbMain, "database", "商城库", "n_db", 0, { dbms: "MYSQL", code: "main" }),
            node(tProduct, "table", "商品表", dbMain, 0, { physicalName: "t_product" }),
            node(tOrder, "table", "订单表", dbMain, 1, { physicalName: "t_order" }),
            node(tPayment, "table", "支付记录表", dbMain, 2, { physicalName: "t_payment" }),
        ],
        [link(makeLinkId(1), "reads", uiProductList, tProduct), link(makeLinkId(2), "crud", mProduct, tProduct)],
    );

    return {
        id: "mobile-shop",
        title: "移动商城：未引用详情页、未引用模块、闲置表与重名模块",
        document,
        expectedIssueIds: [
            expected("module-unreferenced", mOrder),
            expected("ui-unreferenced", uiProductDetail),
            expected("table-unused", tOrder),
            expected("table-unused", tPayment),
            expected("name-duplicate", mOrder, mOrderAdmin),
        ],
    };
}

function buildCrm(): ReviewSample {
    const gSales = makeNodeId(1);
    const mCustomer = makeNodeId(2);
    const uiCustomer = makeNodeId(3);
    const uiCustomerDetail = makeNodeId(4);
    const gOpportunity = makeNodeId(6);
    const mOpportunity = makeNodeId(19);
    const gReport = makeNodeId(7);
    const mReport = makeNodeId(8);
    const uiReport = makeNodeId(10);
    const uiLegacy = makeNodeId(12);
    const dbCrm = makeNodeId(13);
    const tCustomer = makeNodeId(14);
    const tOpportunity = makeNodeId(15);
    const tFollow = makeNodeId(16);
    const tReport = makeNodeId(17);
    const tAudit = makeNodeId(18);
    const refModuleCustomer = makeNodeId(40);
    const refModuleReport = makeNodeId(41);

    const document = makeSampleDocument(
        [
            node(gSales, "functionGroup", "销售与客户", "n_func", 0),
            node(gOpportunity, "functionGroup", "商机", "n_func", 1),
            node(gReport, "functionGroup", "报表", "n_func", 2),
            moduleRef(refModuleCustomer, "客户管理", gSales, mCustomer, 0),
            moduleRef(refModuleReport, "报表中心", gReport, mReport, 0),
            node(mCustomer, "functionModule", "客户管理", "n_instances", 0, { code: "CustomerController" }),
            node(mOpportunity, "functionModule", "商机管理", "n_instances", 1, { code: "OpportunityController" }),
            node(mReport, "functionModule", "报表中心", "n_instances", 2, { code: "ReportController" }),
            node(uiCustomer, "ui", "客户列表", "n_instances", 3, { route: "/customers" }),
            node(uiCustomerDetail, "ui", "客户详情", "n_instances", 4, { route: "/customers/:id" }),
            node(uiReport, "ui", "销售报表", "n_instances", 5, { route: "/reports/sales" }),
            node(uiLegacy, "ui", "遗留页面", "n_instances", 6, { route: "/legacy" }),
            node(makeNodeId(42), "entryGroup", "CRM", "n_entry", 0),
            uiRef(makeNodeId(43), "客户列表", makeNodeId(42), uiCustomer, 0),
            uiRef(makeNodeId(44), "销售报表", makeNodeId(42), uiReport, 1),
            node(dbCrm, "database", "CRM 库", "n_db", 0, { dbms: "MYSQL", code: "crm" }),
            node(tCustomer, "table", "客户表", dbCrm, 0, { physicalName: "t_customer" }),
            node(tOpportunity, "table", "商机表", dbCrm, 1, { physicalName: "t_opportunity" }),
            node(tFollow, "table", "跟进记录表", dbCrm, 2, { physicalName: "t_follow" }),
            node(tReport, "table", "报表快照表", dbCrm, 3, { physicalName: "t_report" }),
            node(tAudit, "table", "审计日志表", dbCrm, 4, { physicalName: "t_audit" }),
        ],
        [link(makeLinkId(1), "crud", mCustomer, tCustomer), link(makeLinkId(2), "reads", uiReport, tReport)],
    );

    return {
        id: "crm",
        title: "CRM：未引用模块、孤立页面与三张闲置表",
        document,
        expectedIssueIds: [
            expected("module-unreferenced", mOpportunity),
            expected("ui-unreferenced", uiCustomerDetail),
            expected("ui-unreferenced", uiLegacy),
            expected("table-unused", tOpportunity),
            expected("table-unused", tFollow),
            expected("table-unused", tAudit),
        ],
    };
}

function buildOpsBackoffice(): ReviewSample {
    const gCampaign = makeNodeId(1);
    const mCampaign = makeNodeId(2);
    const uiCampaign = makeNodeId(3);
    const uiCampaignDetail = makeNodeId(4);
    const gContent = makeNodeId(6);
    const mContent = makeNodeId(16);
    const gReview = makeNodeId(7);
    const mReview = makeNodeId(17);
    const uiReview = makeNodeId(8);
    const gReport = makeNodeId(18);
    const mReport = makeNodeId(11);
    const uiLegacy = makeNodeId(12);
    const gMarketing = makeNodeId(13);
    const gMarketingDup = makeNodeId(14);
    const dbOps = makeNodeId(15);
    const tCampaign = makeNodeId(22);
    const tContent = makeNodeId(23);
    const tReview = makeNodeId(24);
    const tMetric = makeNodeId(19);
    const tAudit = makeNodeId(20);
    const refModuleCampaign = makeNodeId(50);
    const entryGroup = makeNodeId(51);

    const document = makeSampleDocument(
        [
            node(gCampaign, "functionGroup", "运营", "n_func", 0),
            node(gContent, "functionGroup", "内容", "n_func", 1),
            node(gReview, "functionGroup", "审核", "n_func", 2),
            node(gReport, "functionGroup", "数据报表", "n_func", 3),
            node(gMarketing, "functionGroup", "营销", "n_func", 4),
            node(gMarketingDup, "functionGroup", "营销", "n_func", 5),
            moduleRef(refModuleCampaign, "活动管理", gCampaign, mCampaign, 0),
            node(mCampaign, "functionModule", "活动管理", "n_instances", 0, { code: "CampaignController" }),
            node(mContent, "functionModule", "内容管理", "n_instances", 1, { code: "ContentController" }),
            node(mReview, "functionModule", "审核管理", "n_instances", 2, { code: "ReviewController" }),
            node(mReport, "functionModule", "运营报表", "n_instances", 3, { code: "OpsReportController" }),
            node(uiCampaign, "ui", "活动列表", "n_instances", 4, { route: "/campaigns" }),
            node(uiCampaignDetail, "ui", "活动详情", "n_instances", 5, { route: "/campaigns/:id" }),
            node(uiReview, "ui", "审核工作台", "n_instances", 6, { route: "/reviews" }),
            node(uiLegacy, "ui", "旧版运营页", "n_instances", 7, { route: "/ops-legacy" }),
            node(entryGroup, "entryGroup", "运营后台", "n_entry", 0),
            uiRef(makeNodeId(52), "活动列表", entryGroup, uiCampaign, 0),
            uiRef(makeNodeId(53), "活动详情", entryGroup, uiCampaignDetail, 1),
            uiRef(makeNodeId(54), "审核工作台", entryGroup, uiReview, 2),
            node(dbOps, "database", "运营库", "n_db", 0, { dbms: "MYSQL", code: "ops" }),
            node(tCampaign, "table", "活动表", dbOps, 0, { physicalName: "t_campaign" }),
            node(tContent, "table", "内容表", dbOps, 1, { physicalName: "t_content" }),
            node(tReview, "table", "审核记录表", dbOps, 2, { physicalName: "t_review" }),
            node(tMetric, "table", "指标快照表", dbOps, 3, { physicalName: "t_metric" }),
            node(tAudit, "table", "操作审计表", dbOps, 4, { physicalName: "t_audit" }),
        ],
        [link(makeLinkId(1), "crud", mCampaign, tCampaign), link(makeLinkId(2), "reads", uiReview, tMetric)],
    );

    return {
        id: "ops-backoffice",
        title: "运营后台：多个未引用模块、孤岛页面、闲置表与重名分组",
        document,
        expectedIssueIds: [
            expected("module-unreferenced", mContent),
            expected("module-unreferenced", mReview),
            expected("module-unreferenced", mReport),
            expected("ui-unreferenced", uiLegacy),
            expected("table-unused", tContent),
            expected("table-unused", tReview),
            expected("table-unused", tAudit),
            expected("name-duplicate", gMarketing, gMarketingDup),
        ],
    };
}

export const REVIEW_SAMPLES: readonly ReviewSample[] = [buildMobileShop(), buildCrm(), buildOpsBackoffice()];
