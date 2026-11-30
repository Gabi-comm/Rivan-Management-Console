# kubectl defaults for Rivan EKS, written once into the persistent home volume.
# Download a cluster's kubeconfig from EKS > Cluster > Access and save it as ~/.kube/config,
# or run: kubectl config view --raw > ~/.kube/config  after merging. Contains no credentials itself.
if [ -n "$HOME" ]; then
  mkdir -p "$HOME/.kube"
  chmod 700 "$HOME/.kube"
  export KUBECONFIG="$HOME/.kube/config"
fi
