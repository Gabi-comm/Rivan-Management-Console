import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupRestHarness, xmlAll, xmlText } from "./test/s3-rest-harness";

let h: Awaited<ReturnType<typeof setupRestHarness>>;
const bucket = "/rest-config";
const create = (name: string) => h.call("PUT", `/${name}`, { body: "<CreateBucketConfiguration><LocationConstraint>ap-southeast-1</LocationConstraint></CreateBucketConfiguration>" });
const bpa = (enabled = false) => `<PublicAccessBlockConfiguration><BlockPublicAcls>${enabled}</BlockPublicAcls><IgnorePublicAcls>${enabled}</IgnorePublicAcls><BlockPublicPolicy>${enabled}</BlockPublicPolicy><RestrictPublicBuckets>${enabled}</RestrictPublicBuckets></PublicAccessBlockConfiguration>`;
beforeAll(async () => { h = await setupRestHarness(); await create("rest-config"); await create("rest-destination"); });
afterAll(async () => h.teardown());

describe("bucket configuration XML", () => {
  const cases = [
    ["versioning", "<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>", "Status", "Enabled"],
    ["tagging", "<Tagging><TagSet><Tag><Key>team</Key><Value>storage</Value></Tag></TagSet></Tagging>", "Value", "storage"],
    ["cors", "<CORSConfiguration><CORSRule><ID>web</ID><AllowedOrigin>https://example.test</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedHeader>*</AllowedHeader><MaxAgeSeconds>60</MaxAgeSeconds></CORSRule></CORSConfiguration>", "AllowedOrigin", "https://example.test"],
    ["lifecycle", "<LifecycleConfiguration><Rule><ID>expire</ID><Status>Enabled</Status><Filter><Prefix>old/</Prefix></Filter><Expiration><Days>365</Days></Expiration><NoncurrentVersionExpiration><NoncurrentDays>30</NoncurrentDays><NewerNoncurrentVersions>2</NewerNoncurrentVersions></NoncurrentVersionExpiration><AbortIncompleteMultipartUpload><DaysAfterInitiation>7</DaysAfterInitiation></AbortIncompleteMultipartUpload></Rule></LifecycleConfiguration>", "DaysAfterInitiation", "7"],
    ["encryption", "<ServerSideEncryptionConfiguration><Rule><ApplyServerSideEncryptionByDefault><SSEAlgorithm>aws:kms</SSEAlgorithm><KMSMasterKeyID>alias/aws/s3</KMSMasterKeyID></ApplyServerSideEncryptionByDefault><BucketKeyEnabled>true</BucketKeyEnabled></Rule></ServerSideEncryptionConfiguration>", "SSEAlgorithm", "aws:kms"],
    ["website", "<WebsiteConfiguration><IndexDocument><Suffix>index.html</Suffix></IndexDocument><ErrorDocument><Key>error.html</Key></ErrorDocument><RoutingRules><RoutingRule><Condition><KeyPrefixEquals>old/</KeyPrefixEquals></Condition><Redirect><ReplaceKeyPrefixWith>new/</ReplaceKeyPrefixWith></Redirect></RoutingRule></RoutingRules></WebsiteConfiguration>", "ReplaceKeyPrefixWith", "new/"],
    ["logging", "<BucketLoggingStatus><LoggingEnabled><TargetBucket>rest-destination</TargetBucket><TargetPrefix>logs/</TargetPrefix></LoggingEnabled></BucketLoggingStatus>", "TargetBucket", "rest-destination"],
    ["notification", "<NotificationConfiguration><QueueConfiguration><Id>queue</Id><Queue>arn:aws:sqs:ap-southeast-1:111111111111:queue</Queue><Event>s3:ObjectCreated:*</Event><Filter><S3Key><FilterRule><Name>prefix</Name><Value>events/</Value></FilterRule></S3Key></Filter></QueueConfiguration><EventBridgeConfiguration/></NotificationConfiguration>", "Id", "queue"],
    ["ownershipControls", "<OwnershipControls><Rule><ObjectOwnership>BucketOwnerPreferred</ObjectOwnership></Rule></OwnershipControls>", "ObjectOwnership", "BucketOwnerPreferred"],
    ["publicAccessBlock", bpa(), "BlockPublicAcls", "false"],
    ["accelerate", "<AccelerateConfiguration><Status>Enabled</Status></AccelerateConfiguration>", "Status", "Enabled"],
    ["requestPayment", "<RequestPaymentConfiguration><Payer>Requester</Payer></RequestPaymentConfiguration>", "Payer", "Requester"],
    ["object-lock", "<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>GOVERNANCE</Mode><Days>1</Days></DefaultRetention></Rule></ObjectLockConfiguration>", "Mode", "GOVERNANCE"],
  ];
  it.each(cases)("round trips %s and denies other accounts", async (sub, body, tag, value) => {
    expect((await h.call("PUT", `${bucket}?${sub}`, { as: "b", body })).status).toBe(403);
    const put = await h.call("PUT", `${bucket}?${sub}`, { body });
    expect(put.status, put.text).toBeLessThan(300);
    const get = await h.call("GET", `${bucket}?${sub}`);
    expect(get.status, get.text).toBe(200);
    expect(xmlText(get.text, tag)).toBe(value);
    expect((await h.call("GET", `${bucket}?${sub}`, { as: "b" })).status).toBe(403);
  });
  it("returns missing configuration errors and supports deletion", async () => {
    expect(xmlText((await h.call("GET", "/rest-destination?policy")).text, "Code")).toBe("NoSuchBucketPolicy");
    for (const [sub, code] of [["cors", "NoSuchCORSConfiguration"], ["website", "NoSuchWebsiteConfiguration"], ["lifecycle", "NoSuchLifecycleConfiguration"], ["tagging", "NoSuchTagSet"]]) {
      expect((await h.call("DELETE", `${bucket}?${sub}`)).status).toBe(204);
      expect(xmlText((await h.call("GET", `${bucket}?${sub}`)).text, "Code")).toBe(code);
    }
    for (const [sub, code] of [["ownershipControls", "OwnershipControlsNotFoundError"], ["publicAccessBlock", "NoSuchPublicAccessBlockConfiguration"]]) {
      expect((await h.call("DELETE", `/rest-destination?${sub}`)).status).toBe(204);
      expect(xmlText((await h.call("GET", `/rest-destination?${sub}`)).text, "Code")).toBe(code);
    }
  });
  it("rejects malformed documents, invalid rules, and irreversible lock changes", async () => {
    expect(xmlText((await h.call("PUT", `${bucket}?versioning`, { body: "<Wrong/>" })).text, "Code")).toBe("MalformedXML");
    for (const body of ["<VersioningConfiguration garbage><Status>Enabled</Status></VersioningConfiguration>", "<VersioningConfiguration><Status>Enabled&unknown;</Status></VersioningConfiguration>", "<VersioningConfiguration a='1' a='2'><Status>Enabled</Status></VersioningConfiguration>"]) {
      expect(xmlText((await h.call("PUT", `${bucket}?versioning`, { body })).text, "Code")).toBe("MalformedXML");
    }
    expect((await h.call("PUT", `${bucket}?cors`, { body: "<CORSConfiguration><CORSRule><AllowedMethod>TRACE</AllowedMethod></CORSRule></CORSConfiguration>" })).status).toBe(400);
    expect((await h.call("PUT", `${bucket}?versioning`, { body: "<VersioningConfiguration><Status>Suspended</Status></VersioningConfiguration>" })).status).toBe(400);
    expect((await h.call("PUT", `${bucket}?object-lock`, { body: "<ObjectLockConfiguration><ObjectLockEnabled>Disabled</ObjectLockEnabled></ObjectLockConfiguration>" })).status).toBe(400);
    expect((await h.call("PUT", `${bucket}?logging`, { body: "<BucketLoggingStatus><LoggingEnabled><TargetBucket>rest-config</TargetBucket><TargetPrefix/></LoggingEnabled></BucketLoggingStatus>" })).status).toBe(400);
  });
  it("accepts AWS policy ARNs and enforces explicit denies and public access blocks", async () => {
    const policy = JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { AWS: "arn:aws:iam::222222222222:root" }, Action: "s3:GetObject", Resource: "arn:aws:s3:::rest-config/*" }] });
    expect((await h.call("PUT", `${bucket}?policy`, { body: policy })).status).toBe(204);
    expect((await h.call("GET", `${bucket}?policy`)).text).toBe(policy);
    expect(xmlText((await h.call("GET", `${bucket}?policyStatus`)).text, "IsPublic")).toBe("false");
    await h.call("PUT", `${bucket}/shared`, { body: "shared" });
    expect((await h.call("GET", `${bucket}/shared`, { as: "b", headers: { "x-amz-request-payer": "requester" } })).text).toBe("shared");
    await h.call("PUT", `${bucket}?publicAccessBlock`, { body: bpa(true) });
    const publicPolicy = policy.replace('{"AWS":"arn:aws:iam::222222222222:root"}', '"*"');
    expect((await h.call("PUT", `${bucket}?policy`, { body: publicPolicy })).status).toBe(403);
    const deny = JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Deny", Principal: "*", Action: "s3:PutBucketTagging", Resource: "arn:aws:s3:::rest-config" }] });
    await h.call("PUT", `${bucket}?policy`, { body: deny });
    expect((await h.call("DELETE", `${bucket}?tagging`)).status).toBe(403);
    await h.call("DELETE", `${bucket}?policy`);
    await h.call("PUT", `${bucket}?publicAccessBlock`, { body: bpa() });
  });
  it("enforces expected owner and the extra permissions required by upload headers", async () => {
    expect((await h.call("HEAD", bucket, { headers: { "x-amz-expected-bucket-owner": "222222222222" } })).status).toBe(403);
    const policy = JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Deny", Principal: "*", Action: "s3:PutObjectAcl", Resource: "arn:aws:s3:::rest-config/*" }] });
    await h.call("PUT", `${bucket}?policy`, { body: policy });
    expect((await h.call("PUT", `${bucket}/denied-acl`, { body: "x", headers: { "x-amz-acl": "private" } })).status).toBe(403);
    expect((await h.call("POST", `${bucket}/denied-acl?uploads`, { headers: { "x-amz-acl": "private" } })).status).toBe(403);
    await h.call("DELETE", `${bucket}?policy`);
  });
  it("validates create-bucket ACL grants before creating a bucket", async () => {
    const body = "<CreateBucketConfiguration><LocationConstraint>ap-southeast-1</LocationConstraint></CreateBucketConfiguration>";
    const headers = { "x-amz-object-ownership": "ObjectWriter", "x-amz-grant-read": 'id="222222222222"' };
    expect((await h.call("PUT", "/rest-created-acl", { body, headers })).status).toBe(200);
    expect(xmlText((await h.call("GET", "/rest-created-acl?acl")).text, "Permission")).toBe("READ");
    expect((await h.call("PUT", "/rest-rejected-acl", { body, headers: { ...headers, "x-amz-grant-read": 'uri="http://acs.amazonaws.com/groups/global/AllUsers"' } })).status).toBe(403);
    expect((await h.call("HEAD", "/rest-rejected-acl")).status).toBe(404);
  });
});

describe("management configurations", () => {
  const cases = [
    ["intelligent-tiering", "<IntelligentTieringConfiguration><Id>config1</Id><Status>Enabled</Status><Filter><And><Prefix>logs/</Prefix><Tag><Key>kind</Key><Value>audit</Value></Tag></And></Filter><Tiering><Days>90</Days><AccessTier>ARCHIVE_ACCESS</AccessTier></Tiering><Tiering><Days>180</Days><AccessTier>DEEP_ARCHIVE_ACCESS</AccessTier></Tiering></IntelligentTieringConfiguration>"],
    ["metrics", "<MetricsConfiguration><Id>config1</Id><Filter><Prefix>logs/</Prefix></Filter></MetricsConfiguration>"],
    ["inventory", "<InventoryConfiguration><Id>config1</Id><IsEnabled>true</IsEnabled><IncludedObjectVersions>All</IncludedObjectVersions><Destination><S3BucketDestination><Bucket>arn:aws:s3:::rest-destination</Bucket><Format>CSV</Format><Prefix>reports/</Prefix></S3BucketDestination></Destination><Schedule><Frequency>Daily</Frequency></Schedule><OptionalFields><Field>Size</Field><Field>StorageClass</Field></OptionalFields></InventoryConfiguration>"],
  ];
  it.each(cases)("puts, gets, lists and deletes %s by id", async (sub, body) => {
    const put = await h.call("PUT", `${bucket}?${sub}&id=config1`, { body });
    expect(put.status, put.text).toBe(200);
    expect(xmlText((await h.call("GET", `${bucket}?${sub}&id=config1`)).text, "Id")).toBe("config1");
    expect(xmlAll((await h.call("GET", `${bucket}?${sub}`)).text, "Id")).toContain("config1");
    expect((await h.call("PUT", `${bucket}?${sub}&id=wrong`, { body })).status).toBe(400);
    expect((await h.call("DELETE", `${bucket}?${sub}&id=config1`)).status).toBe(204);
    expect(xmlText((await h.call("GET", `${bucket}?${sub}&id=config1`)).text, "Code")).toBe("NoSuchConfiguration");
  });
  it("round trips replication and rejects unversioned targets", async () => {
    const body = "<ReplicationConfiguration><Role>arn:aws:iam::111111111111:role/replication</Role><Rule><ID>replicate</ID><Priority>1</Priority><Status>Enabled</Status><Filter><Prefix>replica/</Prefix></Filter><DeleteMarkerReplication><Status>Enabled</Status></DeleteMarkerReplication><Destination><Bucket>arn:aws:s3:::rest-destination</Bucket><StorageClass>STANDARD_IA</StorageClass><AccessControlTranslation><Owner>Destination</Owner></AccessControlTranslation><ReplicationTime><Status>Enabled</Status><Time><Minutes>15</Minutes></Time></ReplicationTime></Destination></Rule></ReplicationConfiguration>";
    expect((await h.call("PUT", `${bucket}?replication`, { body })).status).toBe(400);
    await h.call("PUT", "/rest-destination?versioning", { body: "<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>" });
    expect((await h.call("PUT", `${bucket}?replication`, { body })).status).toBe(200);
    const get = await h.call("GET", `${bucket}?replication`);
    expect(xmlText(get.text, "Role")).toBe("arn:aws:iam::111111111111:role/replication");
    expect(xmlText(get.text, "Bucket")).toBe("arn:aws:s3:::rest-destination");
    expect((await h.call("DELETE", `${bucket}?replication`)).status).toBe(204);
  });
});

describe("object configurations and locks", () => {
  it("supports version-specific tagging, attributes and ACL grant headers", async () => {
    const put = await h.call("PUT", `${bucket}/configured`, { body: "hello", headers: { "x-amz-grant-read": 'id="222222222222"', "x-amz-sdk-checksum-algorithm": "SHA256" } });
    expect(put.status, put.text).toBe(200);
    const id = put.headers["x-amz-version-id"], path = `${bucket}/configured?versionId=${id}`;
    const tags = "<Tagging><TagSet><Tag><Key>hello</Key><Value>world</Value></Tag></TagSet></Tagging>";
    expect((await h.call("PUT", `${path}&tagging`, { body: tags })).status).toBe(200);
    expect(xmlText((await h.call("GET", `${path}&tagging`)).text, "Value")).toBe("world");
    expect((await h.call("DELETE", `${path}&tagging`)).status).toBe(204);
    expect(xmlText((await h.call("GET", `${path}&acl`)).text, "Permission")).toBe("READ");
    const acl = "<AccessControlPolicy><Owner><ID>ignored</ID></Owner><AccessControlList><Grant><Grantee xmlns:xsi='http://www.w3.org/2001/XMLSchema-instance' xsi:type='Group'><URI>http://acs.amazonaws.com/groups/global/AllUsers</URI></Grantee><Permission>READ</Permission></Grant></AccessControlList></AccessControlPolicy>";
    expect((await h.call("PUT", `${path}&acl`, { body: acl })).status).toBe(200);
    expect(xmlText((await h.call("GET", `${path}&acl`)).text, "URI")).toContain("AllUsers");
    const attributes = await h.call("GET", `${path}&attributes`, { headers: { "x-amz-object-attributes": "ETag,Checksum,ObjectSize,StorageClass" } });
    expect(attributes.status, attributes.text).toBe(200);
    expect(xmlText(attributes.text, "ObjectSize")).toBe("5");
    expect(xmlText(attributes.text, "ChecksumSHA256")).toBeTruthy();
    expect((await h.call("GET", `${path}&attributes`)).status).toBe(400);
    expect((await h.call("PUT", `${bucket}/bad-grant`, { body: "x", headers: { "x-amz-acl": "private", "x-amz-grant-read": 'id="222222222222"' } })).status).toBe(400);
  });
  it("enforces governance bypass, compliance and legal holds through version APIs", async () => {
    const p = await h.call("PUT", `${bucket}/locked`, { body: "locked" }), path = `${bucket}/locked?versionId=${p.headers["x-amz-version-id"]}`;
    expect((await h.call("PUT", `${path}&legal-hold`, { body: "<LegalHold><Status>ON</Status></LegalHold>" })).status).toBe(200);
    expect(xmlText((await h.call("GET", `${path}&legal-hold`)).text, "Status")).toBe("ON");
    expect((await h.call("DELETE", path, { headers: { "x-amz-bypass-governance-retention": "true" } })).status).toBe(403);
    await h.call("PUT", `${path}&legal-hold`, { body: "<LegalHold><Status>OFF</Status></LegalHold>" });
    const compliance = `<Retention><Mode>COMPLIANCE</Mode><RetainUntilDate>${new Date(Date.now() + 86400_000).toISOString()}</RetainUntilDate></Retention>`;
    const extended = compliance.replace(/<RetainUntilDate>[^<]+/, `<RetainUntilDate>${new Date(Date.now() + 2 * 86400_000).toISOString()}`);
    expect((await h.call("PUT", `${path}&retention`, { body: extended })).status).toBe(200);
    expect(xmlText((await h.call("GET", `${path}&retention`)).text, "Mode")).toBe("COMPLIANCE");
    expect((await h.call("PUT", `${path}&retention`, { body: "<Retention/>", headers: { "x-amz-bypass-governance-retention": "true" } })).status).toBe(403);
  });
  it("starts archive restores and rejects duplicate and invalid restores", async () => {
    await h.call("PUT", `${bucket}/archived`, { body: "archive", headers: { "x-amz-storage-class": "GLACIER" } });
    expect((await h.call("GET", `${bucket}/archived`)).status).toBe(403);
    const body = "<RestoreRequest><Days>1</Days><GlacierJobParameters><Tier>Expedited</Tier></GlacierJobParameters></RestoreRequest>";
    expect((await h.call("POST", `${bucket}/archived?restore`, { body })).status).toBe(202);
    expect(xmlText((await h.call("POST", `${bucket}/archived?restore`, { body })).text, "Code")).toBe("RestoreAlreadyInProgress");
    expect((await h.call("POST", `${bucket}/configured?restore`, { body })).status).toBe(403);
  });
});

describe("S3 Control", () => {
  const headers = { "x-amz-account-id": "111111111111" };
  const prefix = "/v20180820/";
  it("round trips account Public Access Block with account isolation", async () => {
    expect((await h.call("GET", `${prefix}configuration/publicAccessBlock`, { headers })).status).toBe(404);
    expect((await h.call("PUT", `${prefix}configuration/publicAccessBlock`, { headers, body: bpa() })).status).toBe(201);
    expect(xmlText((await h.call("GET", `${prefix}configuration/publicAccessBlock`, { headers })).text, "BlockPublicAcls")).toBe("false");
    expect((await h.call("GET", `${prefix}configuration/publicAccessBlock`, { headers, as: "b" })).status).toBe(403);
    expect((await h.call("DELETE", `${prefix}configuration/publicAccessBlock`, { headers })).status).toBe(204);
  });
  it("creates, lists, reads, sets policy/status and deletes access points", async () => {
    const path = `${prefix}accesspoint/test-point`;
    const create = await h.call("PUT", path, { headers, body: `<CreateAccessPointRequest><Bucket>rest-config</Bucket>${bpa()}</CreateAccessPointRequest>` });
    expect(create.status, create.text).toBe(200);
    expect(xmlText(create.text, "Alias")).toMatch(/-s3alias$/);
    expect(xmlText((await h.call("GET", path, { headers })).text, "NetworkOrigin")).toBe("Internet");
    expect(xmlAll((await h.call("GET", `${prefix}accesspoint`, { headers })).text, "Name")).toContain("test-point");
    const policy = JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { AWS: "222222222222" }, Action: "s3:GetObject", Resource: "arn:aws:s3:ap-southeast-1:111111111111:accesspoint/test-point/object/*" }] });
    const { escapeXml } = await import("./s3-xml");
    expect((await h.call("PUT", `${path}/policy`, { headers, body: `<PutAccessPointPolicyRequest><Policy>${escapeXml(policy)}</Policy></PutAccessPointPolicyRequest>` })).status).toBe(200);
    expect((await h.call("GET", `${path}/policy`, { headers })).status).toBe(200);
    expect(xmlText((await h.call("GET", `${path}/policyStatus`, { headers })).text, "IsPublic")).toBe("false");
    expect((await h.call("DELETE", `${path}/policy`, { headers })).status).toBe(204);
    expect((await h.call("DELETE", path, { headers })).status).toBe(204);
  });
  it("creates idempotent batch jobs, changes priority/status and executes the shared engine", async () => {
    await create("rest-batch");
    await h.call("PUT", "/rest-batch/item", { body: "batch object" });
    const manifest = await h.call("PUT", "/rest-batch/manifest.csv", { body: "rest-batch,item\n" });
    const body = `<CreateJobRequest><ConfirmationRequired>true</ConfirmationRequired><Operation><S3PutObjectTagging><TagSet><member><Key>batch</Key><Value>yes</Value></member></TagSet></S3PutObjectTagging></Operation><Report><Enabled>false</Enabled></Report><ClientRequestToken>rest-batch-token</ClientRequestToken><Manifest><Spec><Format>S3BatchOperations_CSV_20180820</Format><Fields><member>Bucket</member><member>Key</member></Fields></Spec><Location><ObjectArn>arn:aws:s3:::rest-batch/manifest.csv</ObjectArn><ETag>${manifest.headers.ETag.replaceAll('"', "")}</ETag></Location></Manifest><Description>REST batch test</Description><Priority>1</Priority><RoleArn>arn:aws:iam::111111111111:role/batch</RoleArn></CreateJobRequest>`;
    const created = await h.call("POST", `${prefix}jobs`, { headers, body });
    expect(created.status, created.text).toBe(200);
    const id = xmlText(created.text, "JobId")!;
    expect(xmlText((await h.call("POST", `${prefix}jobs`, { headers, body })).text, "JobId")).toBe(id);
    expect(xmlText((await h.call("POST", `${prefix}jobs`, { headers, body: body.replace("<Priority>1", "<Priority>2") })).text, "Code")).toBe("IdempotencyException");
    expect(xmlText((await h.call("GET", `${prefix}jobs/${id}`, { headers })).text, "Status")).toBe("Suspended");
    expect(xmlText((await h.call("POST", `${prefix}jobs/${id}/priority?priority=5`, { headers })).text, "Priority")).toBe("5");
    expect((await h.call("POST", `${prefix}jobs/${id}/status?requestedJobStatus=Ready`, { headers })).status).toBe(200);
    const done = await h.call("GET", `${prefix}jobs/${id}`, { headers });
    expect(xmlText(done.text, "Status"), done.text).toBe("Complete");
    expect(xmlText(done.text, "NumberOfTasksSucceeded")).toBe("1");
    expect(xmlText((await h.call("GET", "/rest-batch/item?tagging")).text, "Value")).toBe("yes");
    expect(xmlAll((await h.call("GET", `${prefix}jobs`, { headers })).text, "JobId")).toContain(id);
    expect((await h.call("GET", `${prefix}jobs/${id}`, { headers, as: "b" })).status).toBe(403);
  });
});
