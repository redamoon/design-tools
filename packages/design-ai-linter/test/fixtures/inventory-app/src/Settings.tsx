import { Component } from 'react';

class Settings extends Component<{ tab: string }> {
  render() { return <div>{this.props.tab}</div>; }
}
export default Settings;
