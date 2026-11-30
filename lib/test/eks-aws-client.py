"""Optional real AWS client smoke, launched by EKS_AWSCLI_TEST=1 vitest run lib/eks-rest.test.ts."""
import json, os, subprocess, sys
import boto3
port, credentials, config = sys.argv[1:]
c = json.loads(credentials)
endpoint = f"http://eks.rivan.internal:{port}"
os.environ.update(AWS_ACCESS_KEY_ID=c["accessKeyId"], AWS_SECRET_ACCESS_KEY=c["secretAccessKey"], AWS_DEFAULT_REGION="ap-southeast-1", AWS_ENDPOINT_URL_EKS=endpoint, AWS_CONFIG_FILE=config, AWS_SHARED_CREDENTIALS_FILE=config+".credentials")
eks = boto3.client("eks", endpoint_url=endpoint)
assert "lab" in eks.list_clusters()["clusters"]
assert eks.describe_cluster(name="lab")["cluster"]["certificateAuthority"]["data"] == "Q0E="
assert eks.describe_addon_versions(addonName="coredns")["addons"]
root = "arn:aws:iam::111111111111:root"
assert root in eks.list_access_entries(clusterName="lab")["accessEntries"]
assert eks.describe_access_entry(clusterName="lab", principalArn=root)["accessEntry"]["principalArn"] == root
assert eks.list_associated_access_policies(clusterName="lab", principalArn=root)["associatedAccessPolicies"]
arn = eks.describe_cluster(name="lab")["cluster"]["arn"]
eks.tag_resource(resourceArn=arn, tags={"boto": "yes"})
assert eks.list_tags_for_resource(resourceArn=arn)["tags"]["boto"] == "yes"
eks.untag_resource(resourceArn=arn, tagKeys=["boto"])
# Exercise every implemented AWS operation through botocore's real serializers.
cluster = eks.create_cluster(name="boto", version="1.32", roleArn="arn:aws:iam::111111111111:role/eks", resourcesVpcConfig={"subnetIds":c["subnetIds"],"endpointPublicAccess":False,"endpointPrivateAccess":True})["cluster"]
assert eks.describe_cluster(name="boto")["cluster"]["status"] == "ACTIVE"
eks.create_nodegroup(clusterName="boto",nodegroupName="nodes",nodeRole="arn:aws:iam::111111111111:role/node",subnets=c["subnetIds"],instanceTypes=["t3.small"],scalingConfig={"minSize":0,"maxSize":3,"desiredSize":1})
assert eks.describe_nodegroup(clusterName="boto",nodegroupName="nodes")["nodegroup"]["status"] == "ACTIVE"
assert eks.list_nodegroups(clusterName="boto")["nodegroups"] == ["nodes"]
update = eks.update_nodegroup_config(clusterName="boto",nodegroupName="nodes",scalingConfig={"desiredSize":2})["update"]
assert eks.describe_update(name="boto",nodegroupName="nodes",updateId=update["id"])["update"]["status"] == "Successful"
assert update["id"] in eks.list_updates(name="boto",nodegroupName="nodes")["updateIds"]
eks.update_cluster_version(name="boto",version="1.33")
eks.describe_cluster(name="boto")
eks.update_cluster_config(name="boto",resourcesVpcConfig={"endpointPublicAccess":True})
eks.describe_cluster(name="boto")
eks.create_addon(clusterName="boto",addonName="metrics-server")
assert eks.describe_addon(clusterName="boto",addonName="metrics-server")["addon"]["status"] == "ACTIVE"
assert "metrics-server" in eks.list_addons(clusterName="boto")["addons"]
eks.delete_addon(clusterName="boto",addonName="metrics-server")
principal="arn:aws:iam::111111111111:role/viewer"
eks.create_access_entry(clusterName="boto",principalArn=principal,type="STANDARD")
policy=next(p["arn"] for p in eks.list_access_policies()["accessPolicies"] if p["name"]=="AmazonEKSViewPolicy")
eks.associate_access_policy(clusterName="boto",principalArn=principal,policyArn=policy,accessScope={"type":"namespace","namespaces":["demo"]})
assert eks.list_associated_access_policies(clusterName="boto",principalArn=principal)["associatedAccessPolicies"]
eks.disassociate_access_policy(clusterName="boto",principalArn=principal,policyArn=policy)
eks.delete_access_entry(clusterName="boto",principalArn=principal)
eks.delete_nodegroup(clusterName="boto",nodegroupName="nodes")
assert eks.list_nodegroups(clusterName="boto")["nodegroups"] == []
eks.delete_cluster(name="boto")
cmd = [sys.executable,"-m","awscli","eks"]
updated = subprocess.check_output(cmd+["update-kubeconfig","--name","lab","--kubeconfig",config+".kube"], text=True)
assert "context" in updated
kube = open(config+".kube").read()
assert "get-token" in kube and "command: aws" in kube
result = json.loads(subprocess.check_output(cmd+["get-token","--cluster-name","lab"], text=True))
print("TOKEN_REVIEW_INPUT="+json.dumps(result["status"]["token"]))
print("AWS_CLIENT_OK: boto3 cluster/access/tags/addon versions; aws eks update-kubeconfig and get-token")
